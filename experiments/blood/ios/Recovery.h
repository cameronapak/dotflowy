// Compare real rows, not the formatted projection or a serialized text diff.
static NSDictionary *RecoveryRows(NSData *data){
    if(!data.length)return nil;
    uint64_t h=blood_ios_restore(data.bytes,data.length);
    if(!h)return nil;
    NSMutableDictionary *rows=[NSMutableDictionary dictionary];
    NSMutableArray *path=[NSMutableArray array];
    NSMutableData *buf=[NSMutableData dataWithLength:32768];
    for(uint32_t i=0;;i++){
        uint32_t info[5],key=blood_ios_row(h,i,false,buf.mutableBytes,16384,info,5);
        if(!key)break;
        uint32_t depth=info[1];
        NSNumber *previous=depth<path.count?path[depth]:@0;
        while(path.count>depth)[path removeLastObject];
        NSString *text=[[NSString alloc] initWithCharacters:buf.bytes length:info[0]];
        rows[@(key)]=@{@"text":text,@"parent":path.lastObject?:@0,@"after":previous,@"fold":@(info[2]),@"done":@(info[3]),@"star":@(blood_ios_is_bookmarked(h,key)),@"kind":@(blood_ios_kind(h,key))};
        [path addObject:@(key)];
    }
    blood_ios_drop_book(h);return rows;
}
static NSString *RecoveryLabel(NSDictionary *row){
    NSString *text=row[@"text"];
    if([text containsString:@"||"])return @"Hidden spoiler";
    return text.length?text:@"Untitled";
}
static NSString *RecoveryPath(NSDictionary *rows,NSDictionary *row){
    NSDictionary *parent=rows[row[@"parent"]],*previous=rows[row[@"after"]];
    return [NSString stringWithFormat:@"%@ · %@",parent?RecoveryLabel(parent):@"Home",previous?[@"after " stringByAppendingString:RecoveryLabel(previous)]:@"first"];
}
static NSArray *RecoveryChanges(NSDictionary *before,NSDictionary *now){
    NSMutableArray *changes=[NSMutableArray array];
    NSMutableSet *all=[NSMutableSet setWithArray:before.allKeys]; [all addObjectsFromArray:now.allKeys];
    for(NSNumber *key in [all.allObjects sortedArrayUsingSelector:@selector(compare:)]){
        NSDictionary *a=before[key],*b=now[key];
        if([a isEqual:b])continue;
        if(!a || !b){[changes addObject:@[a?@"Removed":@"Added",RecoveryLabel(a?:b)]];continue;}
        NSMutableArray *details=[NSMutableArray array];
        if(![a[@"text"] isEqual:b[@"text"]])[details addObject:[NSString stringWithFormat:@"Before: %@\nNow: %@",RecoveryLabel(a),RecoveryLabel(b)]];
        if(![a[@"parent"] isEqual:b[@"parent"]] || ![a[@"after"] isEqual:b[@"after"]])
            [details addObject:[NSString stringWithFormat:@"%@ → %@",RecoveryPath(before,a),RecoveryPath(now,b)]];
        if(![a[@"fold"] isEqual:b[@"fold"]])[details addObject:[b[@"fold"] boolValue]?@"Collapsed":@"Expanded"];
        if(![a[@"done"] isEqual:b[@"done"]])[details addObject:[b[@"done"] boolValue]?@"Completed":@"Reopened"];
        if(![a[@"star"] isEqual:b[@"star"]])[details addObject:[b[@"star"] boolValue]?@"Bookmarked":@"Bookmark removed"];
        if(![a[@"kind"] isEqual:b[@"kind"]])[details addObject:@"Bullet style changed"];
        [changes addObject:@[[a[@"text"] isEqual:b[@"text"]]?RecoveryLabel(b):@"Text changed",[details componentsJoinedByString:@"\n"]]];
    }
    return changes;
}

static BOOL IsOutlineCopy(NSString *original, NSString *file){
    NSString *prefix=[original stringByAppendingString:@".copy-"];
    return [file hasPrefix:prefix] && file.length==prefix.length+43 && [file hasSuffix:@".sqlite"] &&
        [[NSUUID alloc] initWithUUIDString:[file substringWithRange:NSMakeRange(prefix.length,36)]]!=nil;
}
static NSDate *CopyDate(NSString *file){
    return [NSFileManager.defaultManager attributesOfItemAtPath:[BookDirectory().path stringByAppendingPathComponent:file] error:nil].fileCreationDate?:NSDate.distantPast;
}
static NSString *CopyTitle(NSString *file){
    return [NSUserDefaults.standardUserDefaults stringForKey:[file stringByAppendingString:@".title"]]?:[NSDateFormatter localizedStringFromDate:CopyDate(file) dateStyle:NSDateFormatterShortStyle timeStyle:NSDateFormatterShortStyle];
}
// Both imported files and local history restore into a new database. Read it
// back before switching, so a failed write never displaces the live outline.
static NSString *SaveSeparateCopy(NSString *original, NSData *bytes, NSDictionary *files){
    uint64_t h=bytes.length?blood_ios_restore(bytes.bytes,bytes.length):0;
    if(!h)return nil;
    NSString *name=[NSString stringWithFormat:@"%@.copy-%@.sqlite",original,NSUUID.UUID.UUIDString];
    LocalBook *copy=[LocalBook new];
    copy.pendingFiles=files;
    uint64_t opened=[copy open:name seed:h];
    BOOL ok=opened && !copy.unsaved && [[copy versions].firstObject[@"data"] isEqual:bytes];
    for(NSString *key in files)@autoreleasepool {
        if(!ok || ![[copy attachment:key] isEqual:files[key]]){ok=NO;break;}
    }
    blood_ios_drop_book(opened?:h);
    return ok?name:nil;
}

// Ask Blood only for the visible titles. The sheet owns no copy of the text.
typedef NS_ENUM(NSUInteger, RestorePlace) { RestoreExact, RestoreHome, RestoreParent };
@interface TrashList : UITableViewController
@property(nonatomic,strong) NSData *keys;
@property(nonatomic,copy) NSDictionary *(^describe)(uint32_t);
@property(nonatomic,copy) uint32_t (^preview)(NSData *);
@property(nonatomic,copy) uint32_t (^needed)(NSData *,uint32_t *);
@property(nonatomic,copy) void (^recover)(uint32_t,RestorePlace,NSData *);
@end
@implementation TrashList {
    NSDictionary *destination;
    uint32_t restoring;
    CGPoint listOffset;
    UIBarButtonItem *closeButton,*selectButton,*restoreButton,*addButton;
    NSMutableIndexSet *picked;
    UILabel *selectionHint;
}
- (void)viewDidLoad {
    [super viewDidLoad];self.title=@"Trash";
    __weak TrashList *owner=self;
    self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner dismissViewControllerAnimated:YES completion:nil];}]];
    closeButton=self.navigationItem.leftBarButtonItem;
    if(self.keys.length>4){
        selectButton=[[UIBarButtonItem alloc] initWithTitle:@"Select" style:UIBarButtonItemStylePlain target:self action:@selector(togglePicking)];
        self.navigationItem.rightBarButtonItem=selectButton;
        restoreButton=[[UIBarButtonItem alloc] initWithTitle:@"Restore together" style:UIBarButtonItemStylePlain target:self action:@selector(restorePicked)];
        [restoreButton setTitleTextAttributes:@{NSForegroundColorAttributeName:UIColor.secondaryLabelColor} forState:UIControlStateDisabled];
        self.navigationController.view.backgroundColor=UIColor.systemGroupedBackgroundColor;
        addButton=[[UIBarButtonItem alloc] initWithTitle:@"Add" style:UIBarButtonItemStylePlain target:self action:@selector(addNeeded)];
        self.toolbarItems=@[[UIBarButtonItem flexibleSpaceItem],restoreButton,[UIBarButtonItem flexibleSpaceItem]];
        selectionHint=[UILabel new];selectionHint.hidden=YES;
        selectionHint.textAlignment=NSTextAlignmentCenter;selectionHint.numberOfLines=2;
        selectionHint.backgroundColor=UIColor.systemGroupedBackgroundColor;
    }
    self.tableView.rowHeight=UITableViewAutomaticDimension;self.tableView.estimatedRowHeight=72;
    [self registerForTraitChanges:@[UITraitPreferredContentSizeCategory.class] withHandler:^(__kindof TrashList *list,UITraitCollection *previous){
        if(UIContentSizeCategoryIsAccessibilityCategory(list.traitCollection.preferredContentSizeCategory))list.navigationController.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;
        if(list->picked)[list updatePicked];else [list.tableView reloadData];
    }];
    if(!self.keys.length){
        UIContentUnavailableConfiguration *empty=UIContentUnavailableConfiguration.emptyConfiguration;
        empty.image=[UIImage systemImageNamed:@"trash"];empty.text=@"Trash is empty";
        empty.secondaryText=@"Deleted bullets from this copy will appear here.";self.contentUnavailableConfiguration=empty;
    }
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    if(!selectionHint)return;
    UIView *container=self.navigationController.view;
    if(selectionHint.superview!=container)[container addSubview:selectionHint];
    [container bringSubviewToFront:selectionHint];
    CGFloat width=container.bounds.size.width;
    CGFloat height=picked?ceil([selectionHint sizeThatFits:CGSizeMake(MAX(1,width-40),CGFLOAT_MAX)].height)+16:0;
    CGFloat bottom=CGRectGetMaxY([self.view convertRect:self.view.safeAreaLayoutGuide.layoutFrame toView:container]);
    selectionHint.frame=CGRectMake(0,bottom-height,width,height);
    if(self.tableView.contentInset.bottom!=height)self.tableView.contentInset=UIEdgeInsetsMake(0,0,height,0);
    // Glass below the opaque hint otherwise shows a detached fragment of a
    // row. Keep the scrolling table clipped to the top of the hint.
    if(picked && !self.tableView.maskView){
        UIView *mask=[UIView new];mask.backgroundColor=UIColor.blackColor;
        self.tableView.maskView=mask;
    }else if(!picked)self.tableView.maskView=nil;
    [self scrollViewDidScroll:self.tableView];
}
- (void)scrollViewDidScroll:(UIScrollView *)scrollView {
    if(!scrollView.maskView)return;
    CGRect bounds=scrollView.bounds;
    bounds.size.height=MAX(0,bounds.size.height-scrollView.adjustedContentInset.bottom);
    scrollView.maskView.frame=bounds;
}
- (void)togglePicking {
    picked=picked?nil:[NSMutableIndexSet indexSet];
    self.navigationItem.leftBarButtonItem=picked?[[UIBarButtonItem alloc] initWithTitle:@"Cancel" style:UIBarButtonItemStylePlain target:self action:@selector(togglePicking)]:closeButton;
    self.navigationItem.rightBarButtonItem=picked?nil:selectButton;
    if(picked){
        UISheetPresentationController *sheet=self.navigationController.sheetPresentationController;
        [sheet animateChanges:^{sheet.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;}];
    }
    [self.navigationController setToolbarHidden:!picked animated:YES];
    [self updatePicked];
}
- (NSData *)pickedKeys {
    NSMutableData *keys=[NSMutableData dataWithCapacity:4*picked.count];
    [picked enumerateIndexesUsingBlock:^(NSUInteger idx,BOOL *stop){
        uint32_t key=(uint32_t)idx;[keys appendBytes:&key length:4];
    }];
    return keys;
}
- (void)addNeeded {
    if(!picked || self.navigationItem.rightBarButtonItem!=addButton)return;
    uint32_t keys[29],n=self.needed([self pickedKeys],keys);
    if(n<=29)for(uint32_t i=0;i<n;i++)[picked addIndex:keys[i]];
    [self updatePicked];
}
- (void)updatePicked {
    self.title=picked.count?[NSString stringWithFormat:@"%lu selected",(unsigned long)picked.count]:picked?@"Select branches":@"Trash";
    __block NSUInteger total=0;
    [picked enumerateIndexesUsingBlock:^(NSUInteger idx,BOOL *stop){
        NSDictionary *branch=self.describe((uint32_t)idx);
        total+=[branch[@"count"] unsignedIntegerValue];
    }];
    NSData *keys=[self pickedKeys];
    restoreButton.enabled=picked.count>=2 && total<=29 && self.preview(keys);
    uint32_t extra[29],n=picked.count && total<=29 && !restoreButton.enabled?self.needed(keys,extra):0;
    self.navigationItem.rightBarButtonItem=picked?nil:selectButton;
    if(n && n<=29){
        addButton.title=[NSString stringWithFormat:@"Add %u",n];
        addButton.accessibilityLabel=[NSString stringWithFormat:@"Select %u needed %@",n,n==1?@"branch":@"branches"];
        self.navigationItem.rightBarButtonItem=addButton;
    }
    NSString *selectionStatus;
    if(total>29)selectionStatus=[NSString stringWithFormat:@"%lu bullets. Choose up to 29.",(unsigned long)total];
    else if(n==UINT32_MAX)selectionStatus=@"Over 29 bullets. Restore newer ones first.";
    else if(restoreButton.enabled)selectionStatus=[NSString stringWithFormat:@"%lu bullets in their original positions",(unsigned long)total];
    else if(n==2)selectionStatus=[NSString stringWithFormat:@"Also select “%@” and “%@”.",self.describe(extra[0])[@"short"],self.describe(extra[1])[@"short"]];
    else if(n>2)selectionStatus=[NSString stringWithFormat:@"%u more branches needed for this order",n];
    else if(n==1)selectionStatus=[NSString stringWithFormat:@"Also select “%@”.",self.describe(extra[0])[@"short"]];
    else if(picked.count<2)selectionStatus=@"Choose two or more branches.";
    else selectionStatus=@"Try restoring one at a time.";
    selectionHint.hidden=!picked;selectionHint.text=selectionStatus;
    selectionHint.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:15] maximumPointSize:22];
    [self.view setNeedsLayout];
    restoreButton.accessibilityHint=selectionStatus;
    [self.tableView reloadData];
    if(picked)UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,selectionStatus);
}
- (void)restorePicked {
    if(!picked || !restoreButton.enabled)return;
    NSData *keys=[self pickedKeys];uint32_t first=self.preview(keys);
    if(first)self.recover(first,RestoreExact,keys);else [self updatePicked];
}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {return destination||picked?1:self.keys.length?2:0;}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    if(destination){uint32_t flags=[destination[@"flags"] unsignedIntValue];return !!(flags&8)+!!(flags&4);}
    return section?1:self.keys.length/4;
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {return destination[@"name"];}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    if(picked)return nil;
    return section?@"Opens a separate outline with everything in Trash. This copy stays unchanged.":@"You can undo a restore.";
}
- (uint32_t)keyAt:(NSIndexPath *)path {return ((const uint32_t *)self.keys.bytes)[self.keys.length/4-1-path.row];}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)path {
    UITableViewCell *cell=[tableView dequeueReusableCellWithIdentifier:@"branch"]?:[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:@"branch"];
    UIListContentConfiguration *c=cell.defaultContentConfiguration;
    c.textProperties.numberOfLines=2;c.secondaryTextProperties.numberOfLines=0;
    cell.accessoryView=nil;cell.accessoryType=UITableViewCellAccessoryNone;cell.accessibilityTraits=UIAccessibilityTraitButton;
    if(destination){
        BOOL parent=!path.row && ([destination[@"flags"] unsignedIntValue]&8);
        c.text=parent?[@"End of " stringByAppendingString:destination[@"parent"]]:@"End of Home";
        c.textProperties.numberOfLines=0;c.textProperties.color=self.view.tintColor;
    }else if(path.section){
        c.image=[UIImage systemImageNamed:@"doc.on.doc"];c.text=@"Open all as a copy…";c.textProperties.color=self.view.tintColor;
    }else{
        uint32_t key=[self keyAt:path];NSDictionary *info=self.describe(key);
        c.text=info[@"name"]?:@"Unavailable";c.secondaryText=info[@"detail"];
        uint32_t flags=[info[@"flags"] unsignedIntValue];
        NSString *action=flags&2?@"Restore":@"Other location…";
        if(picked){
            BOOL checked=[picked containsIndex:key];
            c.image=[UIImage systemImageNamed:checked?@"checkmark.circle.fill":@"circle"];
            c.imageProperties.tintColor=checked?self.view.tintColor:UIColor.secondaryLabelColor;
            c.textProperties.numberOfLines=0;
            c.secondaryText=[NSString stringWithFormat:UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)?@"%@\n%@":@"%@ · %@",info[@"size"],info[@"parent"]];
            if(checked)cell.accessibilityTraits|=UIAccessibilityTraitSelected;
        }else if(!(flags&14)){
            c.secondaryText=@"Open all as a copy to recover this branch.";cell.accessibilityTraits=UIAccessibilityTraitStaticText;
        }else if(UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)){
            c.textProperties.numberOfLines=0;
            NSMutableAttributedString *details=[[NSMutableAttributedString alloc] initWithString:info[@"detail"]];
            [details appendAttributedString:[[NSAttributedString alloc] initWithString:[@"\n" stringByAppendingString:action] attributes:@{NSForegroundColorAttributeName:self.view.tintColor}]];
            c.secondaryAttributedText=details;
        }else{
            __weak TrashList *owner=self;
            UIButton *restore=SheetAction(action,nil,NO,^{[owner restoreKey:key];});
            restore.accessibilityLabel=[NSString stringWithFormat:flags&2?@"Restore %@":@"Choose another location for %@",c.text];[restore sizeToFit];cell.accessoryView=restore;
        }
    }
    cell.contentConfiguration=c;return cell;
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(picked){
        uint32_t key=[self keyAt:path];
        if([picked containsIndex:key])[picked removeIndex:key];
        else if(picked.count<29)[picked addIndex:key];
        else { UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Select up to 29 bullets.");return; }
        [self updatePicked];return;
    }
    if(destination){
        BOOL parent=!path.row && ([destination[@"flags"] unsignedIntValue]&8);
        self.recover(restoring,parent?RestoreParent:RestoreHome,nil);return;
    }
    if(path.section){self.recover(0,RestoreExact,nil);return;}
    [self restoreKey:[self keyAt:path]];
}
- (void)cancelDestination {
    destination=nil;self.title=@"Trash";self.navigationItem.leftBarButtonItem=closeButton;
    self.navigationItem.rightBarButtonItem=selectButton;
    [self.tableView reloadData];[self.tableView layoutIfNeeded];self.tableView.contentOffset=listOffset;
}
- (void)restoreKey:(uint32_t)key {
    if(self.presentedViewController)return;
    NSDictionary *info=self.describe(key);
    if(!info){self.navigationItem.prompt=@"Outline changed. Reopen Trash.";return;}
    uint32_t flags=[info[@"flags"] unsignedIntValue];
    if(flags&2){self.recover(key,RestoreExact,nil);return;}
    if(!(flags&12))return;
    if(UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)){
        destination=info;restoring=key;listOffset=self.tableView.contentOffset;
        self.title=@"Restore to";
        self.navigationItem.rightBarButtonItem=nil;
        self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel target:self action:@selector(cancelDestination)];
        UISheetPresentationController *sheet=self.navigationController.sheetPresentationController;
        [sheet animateChanges:^{sheet.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;}];
        [self.tableView reloadData];self.tableView.contentOffset=CGPointMake(0,-self.tableView.adjustedContentInset.top);
        UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,nil);return;
    }
    NSString *detail=[info[@"detail"] stringByAppendingString:flags&8?@"\nWhere should this branch go?":@"\nAdd this branch at the end of Home instead?"];
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:info[@"name"] message:detail preferredStyle:UIAlertControllerStyleAlert];
    if(flags&8)[ask addAction:[UIAlertAction actionWithTitle:[@"End of " stringByAppendingString:info[@"parent"]] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){self.recover(key,RestoreParent,nil);}]];
    if(flags&4)[ask addAction:[UIAlertAction actionWithTitle:flags&8?@"End of Home":@"Restore to Home" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){self.recover(key,RestoreHome,nil);}]];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [self presentViewController:ask animated:YES completion:nil];
}
@end

@interface RecoveryCenter : UITableViewController
@property(nonatomic,copy) void (^openFile)(NSString *);
@end
@implementation RecoveryCenter {
    LocalBook *store;
    NSString *original;
    NSArray *files,*versions,*changes;
    NSDictionary *latest;
    NSInteger selected;
    BOOL damaged;
}
- (instancetype)initWithStore:(LocalBook *)book original:(NSString *)name {
    self=[super initWithStyle:UITableViewStyleInsetGrouped]; if(!self)return nil;
    store=book; original=name; self.title=@"Recovery Center";
    NSMutableArray *list=[NSMutableArray array];
    NSArray *saved=[book versions];
    damaged=![saved.firstObject[@"data"] length];
    for(NSDictionary *v in saved){
        if(![v[@"data"] length])continue;
        [list addObject:@{@"label":list.count?@"Previous save":damaged?@"Last readable save":@"Current save",@"data":v[@"data"],@"detail":[NSString stringWithFormat:@"Version %@",v[@"generation"]]}];
    }
    for(NSDictionary *v in saved){
        NSData *base=v[@"base"];
        if(!base.length || !RecoveryRows(base))continue;
        if(![[list valueForKey:@"data"] containsObject:base])
            [list addObject:@{@"label":@"Before typing",@"data":base,@"detail":@"Start of this editing run"}];
        break;
    }
    versions=list;
    latest=RecoveryRows(list.firstObject[@"data"]);
    [self selectVersion:list.count>1 && !damaged?list.count-1:0];
    NSMutableArray *names=[NSMutableArray array];
    for(NSString *file in [NSFileManager.defaultManager contentsOfDirectoryAtPath:BookDirectory().path error:nil]){
        if(IsOutlineCopy(name,file) && ![file isEqual:store.name])[names addObject:file];
    }
    [names sortUsingComparator:^NSComparisonResult(NSString *a,NSString *b){return [CopyDate(b) compare:CopyDate(a)];}];
    if(![store.name isEqual:name])[names insertObject:name atIndex:0];
    files=names;return self;
}
- (void)selectVersion:(NSInteger)index {
    selected=index;
    changes=index?RecoveryChanges(RecoveryRows(versions[index][@"data"]),latest):@[];
    if(self.isViewLoaded)[self.tableView reloadData];
}
- (void)viewDidLoad {
    [super viewDidLoad];
    __weak RecoveryCenter *owner=self;
    self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner dismissViewControllerAnimated:YES completion:nil];}]];
}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {return 4;}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    if(section==0)return versions.count;
    if(section==1)return versions.count?1:0;
    if(section==2)return changes.count;
    return files.count;
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if(section==0)return [store.name isEqual:original]?@"Original outline":[@"Restored copy · " stringByAppendingString:CopyTitle(store.name)];
    if(section==2 && selected)return changes.count?[NSString stringWithFormat:@"%lu changed %@ · Before → now",(unsigned long)changes.count,changes.count==1?@"bullet":@"bullets"]:@"No changes";
    if(section==3 && files.count)return @"Open another outline";
    return nil;
}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    if(section==0 && damaged)return versions.count?@"The latest save is damaged. The readable version is protected.":@"No readable versions. Stored data was left untouched.";
    if(section==1 && versions.count)return [NSString stringWithFormat:@"Open the entire outline from %@ as a copy. This outline stays unchanged. Switching clears Undo.",versions[selected][@"label"]];
    return nil;
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)path {
    UITableViewCell *cell=[tableView dequeueReusableCellWithIdentifier:@"version"]?:[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:@"version"];
    UIListContentConfiguration *c=UIListContentConfiguration.subtitleCellConfiguration;
    cell.accessoryType=UITableViewCellAccessoryNone; cell.selectionStyle=UITableViewCellSelectionStyleDefault;
    if(path.section==0){
        c.text=versions[path.row][@"label"]; c.secondaryText=versions[path.row][@"detail"];
        if(path.row==selected)cell.accessoryType=UITableViewCellAccessoryCheckmark;
    }else if(path.section==1){
        c.text=selected||damaged?@"Open this version as a copy":@"Duplicate this outline"; c.image=[UIImage systemImageNamed:@"doc.on.doc"]; c.textProperties.color=UIColor.systemBlueColor;
    }else if(path.section==2){
        c.text=changes[path.row][0]; c.secondaryText=changes[path.row][1]; c.textProperties.numberOfLines=2; c.secondaryTextProperties.numberOfLines=0; cell.selectionStyle=UITableViewCellSelectionStyleNone;
    }else {
        NSString *file=files[path.row];
        if([file isEqual:original]) c.text=@"Original outline";
        else {
            c.text=[NSUserDefaults.standardUserDefaults stringForKey:[file stringByAppendingString:@".title"]]?:@"Restored copy";
            c.secondaryText=[@"Restored " stringByAppendingString:[NSDateFormatter localizedStringFromDate:CopyDate(file) dateStyle:NSDateFormatterMediumStyle timeStyle:NSDateFormatterMediumStyle]];
        }
        cell.accessoryType=UITableViewCellAccessoryDisclosureIndicator;
    }
    cell.contentConfiguration=c;return cell;
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(path.section==0){[self selectVersion:path.row];return;}
    if(path.section==3){self.openFile(files[path.row]);return;}
    if(path.section!=1)return;
    NSData *bytes=versions[selected][@"data"];
    NSString *name=SaveSeparateCopy(original,bytes,nil);
    if(name){
        NSString *from=[store.name isEqual:original]?@"original outline":CopyTitle(store.name);
        NSString *title=[NSString stringWithFormat:@"%@ · %@",versions[selected][@"label"],from];
        [NSUserDefaults.standardUserDefaults setObject:title forKey:[name stringByAppendingString:@".title"]];
        self.openFile(name);
    }
    else self.navigationItem.prompt=@"Couldn’t verify a copy. Original untouched.";
}
@end
