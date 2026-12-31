// All u32 values are reserved for real outline IDs and Home.
static const uint64_t TodayDestination=1ULL<<32;

static uint32_t FindTerm(NSString *text,NSString *term,uint32_t mode,NSString **updated){
    NSData *q=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSData *token=[term dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint16_t out[512];
    uint32_t n=blood_ios_filter(q.length?q.bytes:out,q.length/2,token.bytes,token.length/2,mode,out,512);
    if(updated && n<=512)*updated=[[NSString alloc] initWithCharacters:out length:n];
    return n;
}

// This sheet edits the search field, never a second set of filter flags.
// Blood owns the quoted tokens, polarity and OR groups on both platforms.
@interface FindFilters : UITableViewController
@property(nonatomic,copy) NSArray *groups;
@property(nonatomic,copy) uint32_t (^apply)(NSString *,uint32_t);
@property(nonatomic,copy) NSString *(^summary)(void);
@property(nonatomic,copy) void (^reset)(void);
@end
@implementation FindFilters
- (void)viewDidLoad {
    [super viewDidLoad];self.title=@"Filters";
    self.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:self action:@selector(done)];
    self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithTitle:@"Clear" style:UIBarButtonItemStylePlain target:self action:@selector(clearFilters)];
    self.navigationItem.leftBarButtonItem.accessibilityLabel=@"Clear filters";
    [self updateSummary];
}
- (void)clearFilters {self.reset();[self.tableView reloadData];[self updateSummary];}
- (void)updateSummary {
    BOOL active=NO;
    for(NSArray *group in self.groups)for(NSArray *pair in group)if(self.apply(pair[1],0))active=YES;
    self.navigationItem.leftBarButtonItem.enabled=active;
    self.navigationItem.prompt=self.summary();
}
- (void)tableView:(UITableView *)table willDisplayHeaderView:(UIView *)v forSection:(NSInteger)section {
    ((UITableViewHeaderFooterView *)v).textLabel.textColor=DetailInk();
}
- (void)done {[self dismissViewControllerAnimated:YES completion:nil];}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)t {return self.groups.count;}
- (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s {return [self.groups[s] count];}
- (NSString *)tableView:(UITableView *)t titleForHeaderInSection:(NSInteger)s {return @[@"Common",@"Node type",@"Content"][s];}
- (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleDefault reuseIdentifier:nil];
    cell.selectionStyle=UITableViewCellSelectionStyleNone;
    NSArray *pair=self.groups[p.section][p.row];
    UILabel *name=[UILabel new];name.text=pair[0];name.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    name.numberOfLines=0;name.adjustsFontForContentSizeCategory=YES;
    UISegmentedControl *choices=[[UISegmentedControl alloc] initWithItems:@[@"Any",@"Yes",@"No"]];
    BOOL large=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    UIFont *font=[UIFont systemFontOfSize:large?MIN(28,[UIFont preferredFontForTextStyle:UIFontTextStyleBody].pointSize):15 weight:UIFontWeightMedium];
    [choices setTitleTextAttributes:@{NSFontAttributeName:font} forState:UIControlStateNormal];
    uint32_t state=self.apply(pair[1],0);
    void (^style)(UISegmentedControl *,BOOL)=^(UISegmentedControl *control,BOOL active){
        control.selectedSegmentTintColor=active?UIColor.labelColor:nil;
        [control setTitleTextAttributes:@{NSFontAttributeName:font,NSForegroundColorAttributeName:active?UIColor.systemBackgroundColor:UIColor.labelColor} forState:UIControlStateSelected];
    };
    style(choices,state!=0);
    choices.selectedSegmentIndex=state>2?UISegmentedControlNoSegment:state;
    choices.accessibilityLabel=pair[0];
    if(state==3)name.text=[pair[0] stringByAppendingString:@" · Mixed"];
    __weak FindFilters *owner=self;
    [choices addAction:[UIAction actionWithHandler:^(UIAction *action){
        FindFilters *page=owner;if(!page)return;
        UISegmentedControl *sender=action.sender;
        NSInteger choice=sender.selectedSegmentIndex;
        uint32_t result=page.apply(pair[1],choice==0?3:(uint32_t)choice);
        if(result==UINT32_MAX){
            uint32_t prior=page.apply(pair[1],0);sender.selectedSegmentIndex=prior>2?UISegmentedControlNoSegment:prior;
            page.navigationItem.prompt=@"Shorten the search to add a filter";return;
        }
        style(sender,choice!=0);
        name.text=pair[0];[page updateSummary];
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,page.navigationItem.prompt);
    }] forControlEvents:UIControlEventValueChanged];
    UIStackView *row=[[UIStackView alloc] initWithArrangedSubviews:@[name,choices]];
    BOOL stack=large||t.bounds.size.width<370;
    row.axis=stack?UILayoutConstraintAxisVertical:UILayoutConstraintAxisHorizontal;
    row.alignment=stack?UIStackViewAlignmentFill:UIStackViewAlignmentCenter;row.spacing=8;
    row.translatesAutoresizingMaskIntoConstraints=NO;[cell.contentView addSubview:row];
    UILayoutGuide *g=cell.contentView.layoutMarginsGuide;
    if(!stack)[choices.widthAnchor constraintEqualToConstant:156].active=YES;
    [NSLayoutConstraint activateConstraints:@[[row.leadingAnchor constraintEqualToAnchor:g.leadingAnchor],[row.trailingAnchor constraintEqualToAnchor:g.trailingAnchor],[row.topAnchor constraintEqualToAnchor:g.topAnchor],[row.bottomAnchor constraintEqualToAnchor:g.bottomAnchor],[choices.heightAnchor constraintGreaterThanOrEqualToConstant:large?56:40]]];
    return cell;
}
@end

// The editor owns the notebook for the lifetime of the presented controller.
// Saved searches belong to the local profile, never to an imported notebook.
// An unreadable library must not be replaced by an empty one on the next pin.
static NSURL *FilterFile(void){return [BookDirectory() URLByAppendingPathComponent:@"SavedFilters.json"];}
static NSMutableArray *ReadFilters(void){
    NSURL *file=FilterFile();if(!file)return nil;
    NSError *error=nil;
    NSData *data=[NSData dataWithContentsOfURL:file options:0 error:&error];
    if(!data)return [error.domain isEqual:NSCocoaErrorDomain] && error.code==NSFileReadNoSuchFileError?[NSMutableArray array]:nil;
    NSArray *list=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if(![list isKindOfClass:NSArray.class])return nil;
    NSMutableSet *ids=[NSMutableSet set];
    for(NSDictionary *row in list){
        if(![row isKindOfClass:NSDictionary.class] || ![row[@"createdAt"] isKindOfClass:NSNumber.class])return nil;
        for(NSString *key in @[@"id",@"name",@"query"])if(![row[key] isKindOfClass:NSString.class] || ![row[key] length] || [row[key] length]>512)return nil;
        if([ids containsObject:row[@"id"]])return nil;
        [ids addObject:row[@"id"]];
    }
    return [list mutableCopy];
}
static BOOL WriteFilters(NSMutableArray *current,NSArray *next){
    NSURL *file=FilterFile();if(!current || !file)return NO;
    NSData *data=[NSJSONSerialization dataWithJSONObject:next options:0 error:nil];
    if(![data writeToURL:file options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:nil])return NO;
    [current setArray:next];return YES;
}

// Keep indices, not rendered cells or a second copy of every note.
@interface OutlineFind : UITableViewController <UISearchBarDelegate>
@property(nonatomic) uint64_t book;
@property(nonatomic) uint32_t root, returnSource, occurrence, linkingFrom;
@property(nonatomic) BOOL choosing, here, masked, hideToday, backlinks, writableOnly, requireParent;
@property(nonatomic,copy) NSString *query;
@property(nonatomic,copy) NSArray<NSNumber *> *stars, *recent;
@property(nonatomic,strong) NSMutableArray *saved;
@property(nonatomic,copy) void (^savedChanged)(void);
@property(nonatomic) uint32_t availableActions;
@property(nonatomic,copy) NSString *actionPage, *actionTarget;
@property(nonatomic,copy) void (^runAction)(uint32_t);
@property(nonatomic,copy) void (^open)(uint64_t,NSString *,BOOL);
@property(nonatomic,copy) void (^showOutline)(uint32_t,NSString *,BOOL);
@end

@implementation OutlineFind {
    UISearchBar *search;
    UIButton *showResults;
    NSArray *filterGroups;
    UIScrollView *activeFilters;
    NSMutableData *indexData, *matches, *buffer;
    NSMutableData *ordinals;
    NSMutableDictionary *byKey;
    NSArray<NSArray<NSNumber *> *> *groups;
    NSArray<NSString *> *labels;
    NSArray *shortcuts;
    UIBarButtonItem *actionButton, *filterButton;
    uint32_t actionIDs[32], actionCount, groupedCount;
    BOOL actionsOnly, browsingActions, literalQuery;
    NSString *branchTitle;
    uint32_t resultCount;
    BOOL listing;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.title=self.linkingFrom?@"Link to note":self.choosing?@"Add to":@"Find";
    if(!self.choosing)self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose target:self action:@selector(close)];
    uint32_t dummy=0,n=blood_ios_index(self.book,&dummy,0);
    indexData=[NSMutableData dataWithLength:n*16]; matches=[NSMutableData dataWithLength:n*4];
    buffer=[NSMutableData dataWithLength:32768];
    blood_ios_index(self.book,indexData.mutableBytes,n*4);
    const uint32_t *rows=indexData.bytes;
    byKey=[NSMutableDictionary dictionary];
    for(uint32_t i=0;i<n;i++)byKey[@(rows[i*4])]=@(i);
    if(self.occurrence){
        resultCount=blood_ios_places(self.book,self.occurrence,matches.mutableBytes,n);
        listing=YES;
        self.title=[self nameAt:[byKey[@(self.occurrence)] unsignedIntValue]];
        labels=@[[NSString stringWithFormat:@"Appears in %u places",resultCount]];
        // Only immediate siblings count. Skip each subtree in one jump.
        ordinals=[NSMutableData dataWithLength:n*sizeof(uint32_t)];
        uint32_t *ordinal=ordinals.mutableBytes;
        for(uint32_t i=0;i<n;i++){
            uint32_t next=rows[4*i+3];
            if(next<n && rows[4*next+1]==rows[4*i+1])ordinal[next]=ordinal[i]+1;
        }
        groups=@[@[]];
        return;
    }
    if(self.backlinks){
        uint32_t count=blood_ios_backlinks(self.book,self.root,matches.mutableBytes,n);
        self.title=[NSString stringWithFormat:@"%u %@",count,count==1?@"backlink":@"backlinks"];
        const uint32_t *ids=matches.bytes;
        NSMutableArray *sources=[NSMutableArray arrayWithCapacity:count];
        for(uint32_t i=0;i<count;i++)[sources addObject:@(ids[i])];
        uint32_t day=blood_ios_day_key(self.book,self.root);
        if(day>=10000000 && day<100000000)labels=@[@"Notes that link here or mention this date"];
        else labels=@[@"Notes that link here"];
        groups=@[sources];
        return;
    }
    search=[[UISearchBar alloc] initWithFrame:CGRectMake(0,0,self.view.bounds.size.width,56)];
    search.searchBarStyle=UISearchBarStyleMinimal;
    search.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityLarge;
    [search setImage:[UIImage systemImageNamed:@"magnifyingglass"] forSearchBarIcon:UISearchBarIconSearch state:UIControlStateNormal];
    search.placeholder=self.linkingFrom?@"Search notes":self.choosing?@"Find a destination":@"Search notes, #tags or is:todo";
    search.autocapitalizationType=UITextAutocapitalizationTypeNone;
    search.autocorrectionType=UITextAutocorrectionTypeNo;
    search.smartQuotesType=UITextSmartQuotesTypeNo;
    search.delegate=self; search.text=self.query;literalQuery=YES;
    if(!self.choosing && !self.linkingFrom){
        self.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithImage:[UIImage systemImageNamed:@"line.3.horizontal.decrease.circle"] style:UIBarButtonItemStylePlain target:self action:@selector(openFilters)];
        self.navigationItem.rightBarButtonItem.accessibilityLabel=@"Filters";
        if(self.availableActions){
            filterButton=self.navigationItem.rightBarButtonItem;
            actionButton=[[UIBarButtonItem alloc] initWithImage:[UIImage systemImageNamed:@"bolt"] style:UIBarButtonItemStylePlain target:self action:@selector(toggleActions)];
            actionButton.accessibilityLabel=@"Search actions";
            self.navigationItem.rightBarButtonItems=@[filterButton,actionButton];
            search.placeholder=@"Search notes or actions";
        }
    }
    if(self.root && !self.choosing && !self.linkingFrom){
        NSString *title=[self nameAt:[byKey[@(self.root)] unsignedIntValue]];
        branchTitle=title.length<=14?title:@"This branch";
        search.scopeButtonTitles=@[@"Home",branchTitle];
        search.showsScopeBar=YES; search.selectedScopeButtonIndex=self.here?1:0;
    }
    [search sizeToFit];
    UIView *header=[[UIView alloc] initWithFrame:search.frame];
    search.autoresizingMask=UIViewAutoresizingFlexibleWidth;
    [header addSubview:search];self.tableView.tableHeaderView=header;
    if(!self.choosing && !self.linkingFrom){
        filterGroups=[OutlineFind availableFilters:indexData.length && blood_ios_kind(self.book,((uint32_t *)indexData.bytes)[0])];
        activeFilters=[UIScrollView new];activeFilters.showsHorizontalScrollIndicator=NO;
        activeFilters.autoresizingMask=UIViewAutoresizingFlexibleWidth;[header addSubview:activeFilters];
        if(self.showOutline){
            UIButtonConfiguration *style=UIButtonConfiguration.plainButtonConfiguration;
            style.image=[UIImage systemImageNamed:@"list.bullet.indent"];style.imagePadding=8;
            style.title=@"Show in outline";
            showResults=[UIButton buttonWithConfiguration:style primaryAction:nil];
            showResults.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;
            showResults.autoresizingMask=UIViewAutoresizingFlexibleWidth;
            [showResults addTarget:self action:@selector(openOutline) forControlEvents:UIControlEventTouchUpInside];
            [header addSubview:showResults];
        }
    }
    self.tableView.keyboardDismissMode=UIScrollViewKeyboardDismissModeOnDrag;
    // A table header keeps the old search bar height across Dynamic Type changes.
    [self registerForTraitChanges:@[UITraitPreferredContentSizeCategory.class] withHandler:^(__kindof OutlineFind *picker,UITraitCollection *old){
        [picker->search sizeToFit];
        if(picker->activeFilters)[picker filter];
        else {
            UIView *header=picker.tableView.tableHeaderView;
            header.frame=picker->search.frame;
            picker.tableView.tableHeaderView=header;
        }
    }];
    [self filter];
}
- (void)openOutline {
    if(!listing || !resultCount || search.searchTextField.markedTextRange)return;
    uint32_t first=[self keyAt:[NSIndexPath indexPathForRow:0 inSection:0]];
    if(self.here && first==self.root){
        if(resultCount<2)return;
        first=[self keyAt:[NSIndexPath indexPathForRow:1 inSection:0]];
    }
    [self dismissViewControllerAnimated:YES completion:^{self.showOutline(first,self.query,self.here);}];
}
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    if(self.occurrence){
        const uint32_t *positions=matches.bytes;
        uint32_t here=[byKey[@(self.occurrence)] unsignedIntValue];
        for(uint32_t i=0;i<resultCount;i++)if(positions[i]==here){
            [self.tableView scrollToRowAtIndexPath:[NSIndexPath indexPathForRow:i inSection:0] atScrollPosition:UITableViewScrollPositionMiddle animated:NO];break;
        }
        return;
    }
    if(self.returnSource){
        NSUInteger i=[groups.firstObject indexOfObject:@(self.returnSource)];
        if(listing){
            const uint32_t *hits=matches.bytes;
            NSNumber *target=byKey[@(self.returnSource)];
            for(uint32_t j=0;target && j<resultCount;j++)if(hits[j]==target.unsignedIntValue){i=j;break;}
        }
        if(i!=NSNotFound){
            NSIndexPath *p=[NSIndexPath indexPathForRow:i inSection:0];
            [self.tableView selectRowAtIndexPath:p animated:NO scrollPosition:UITableViewScrollPositionMiddle];
            [self.tableView deselectRowAtIndexPath:p animated:YES];
            UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,[self.tableView cellForRowAtIndexPath:p]);
        }
    }
    if(!self.choosing && !self.query.length)[search becomeFirstResponder];
}
- (void)close { [self dismissViewControllerAnimated:YES completion:nil]; }
+ (NSArray *)availableFilters:(BOOL)imported {
    NSMutableArray *common=[@[@[@"To-do",@"is:todo"],@[@"Completed",@"is:complete"],@[@"Has children",@"has:children"],@[@"Has link",@"has:link"]] mutableCopy];
    NSMutableArray *content=[@[@[@"Quote",@"is:quote"],@[@"Highlight",@"highlight:"]] mutableCopy];
    if(imported){
        [common addObject:@[@"Mirror",@"is:mirror"]];[content addObject:@[@"AI-created",@"is:agent"]];
        return @[common,@[@[@"Bullet",@"is:bullet"],@[@"Paragraph",@"is:paragraph"],@[@"Numbered",@"is:numbered"],@[@"Embed",@"is:embed"]],content];
    }
    return @[common,@[@[@"Bullet",@"is:bullet"]],content];
}
- (void)openFilters {
    if(search.searchTextField.markedTextRange || self.presentedViewController)return;
    [search resignFirstResponder];
    FindFilters *page=[[FindFilters alloc] initWithStyle:UITableViewStyleInsetGrouped];
    page.groups=filterGroups;
    __weak OutlineFind *owner=self;
    page.reset=^{
        OutlineFind *f=owner;if(!f)return;
        NSString *query=f->search.text;
        for(NSArray *group in f->filterGroups)for(NSArray *pair in group)if(FindTerm(query,pair[1],0,NULL))FindTerm(query,pair[1],3,&query);
        f->search.text=query;[f filter];
    };
    page.apply=^uint32_t(NSString *term,uint32_t mode){
        OutlineFind *f=owner;if(!f)return UINT32_MAX;
        NSString *next=nil;
        uint32_t n=FindTerm(f->search.text,term,mode,mode?&next:NULL);
        if(next){f->search.text=next;[f filter];}
        return n;
    };
    page.summary=^NSString *{
        OutlineFind *f=owner;if(!f || !f->listing)return @"Choose a filter";
        return [NSString stringWithFormat:@"%u %@ · %@",f->resultCount,f->resultCount==1?@"match":@"matches",f.here?f->branchTitle:@"Home"];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:page];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)searchBar:(UISearchBar *)bar textDidChange:(NSString *)text { literalQuery=NO;[self filter]; }
- (void)searchBar:(UISearchBar *)bar selectedScopeButtonIndexDidChange:(NSInteger)i { [self filter]; }
- (void)toggleActions {
    if(search.searchTextField.markedTextRange)return;
    browsingActions=!actionsOnly;
    if(!browsingActions && [self.query hasPrefix:@">"])search.text=[self.query substringFromIndex:1];
    literalQuery=!browsingActions;
    [self filter];
    if(browsingActions && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)) [search resignFirstResponder];
    else [search becomeFirstResponder];
}
- (void)searchBarSearchButtonClicked:(UISearchBar *)bar {
    if(bar.searchTextField.markedTextRange)return;
    [bar resignFirstResponder];
    if(listing && resultCount)[self tableView:self.tableView didSelectRowAtIndexPath:[NSIndexPath indexPathForRow:0 inSection:0]];
    else if(actionsOnly && actionCount==1)[self tableView:self.tableView didSelectRowAtIndexPath:[NSIndexPath indexPathForRow:0 inSection:groups.count]];
}
- (void)updateFilters:(UIContentUnavailableConfiguration *)empty {
    if(!activeFilters || search.searchTextField.markedTextRange)return;
    for(UIView *v in activeFilters.subviews)if([v isKindOfClass:UIButton.class])[v removeFromSuperview];
    UIView *header=self.tableView.tableHeaderView;
    CGFloat x=16,height=44;
    NSUInteger count=0;
    __weak OutlineFind *owner=self;
    if(!actionsOnly)for(NSArray *group in filterGroups)for(NSArray *pair in group){
        uint32_t state=FindTerm(search.text,pair[1],0,NULL);
        if(!state || state>3)continue;
        count++;
        NSString *label=[NSString stringWithFormat:@"%@: %@",pair[0],@[@"",@"Yes",@"No",@"Mixed"][state]];
        UIAction *remove=[UIAction actionWithHandler:^(UIAction *a){
            OutlineFind *f=owner;if(!f || f->search.searchTextField.markedTextRange)return;
            NSString *next=nil;FindTerm(f->search.text,pair[1],3,&next);
            if(next){f->search.text=next;[f filter];}
        }];
        UIButtonConfiguration *config=UIButtonConfiguration.tintedButtonConfiguration;
        config.baseForegroundColor=UIColor.labelColor;
        config.baseBackgroundColor=UIColor.systemBlueColor;
        config.title=label;config.image=[UIImage systemImageNamed:@"xmark"];config.imagePlacement=NSDirectionalRectEdgeTrailing;
        config.imagePadding=6;config.cornerStyle=UIButtonConfigurationCornerStyleCapsule;config.buttonSize=UIButtonConfigurationSizeSmall;
        UIButton *chip=[UIButton buttonWithConfiguration:config primaryAction:remove];
        chip.accessibilityLabel=[@"Remove " stringByAppendingString:label];
        [chip sizeToFit];height=MAX(height,chip.bounds.size.height);
        chip.frame=CGRectMake(x,0,chip.bounds.size.width,height);[activeFilters addSubview:chip];x=CGRectGetMaxX(chip.frame)+8;
        if(empty && !empty.buttonProperties.primaryAction){
            NSString *next=nil;FindTerm(search.text,pair[1],3,&next);
            if(!next.length)continue;
            NSData *q=[next dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            uint32_t dummy=0,n=blood_ios_find(self.book,self.here?self.root:0,q.bytes,q.length/2,&dummy,0);
            if(n){
                empty.button.title=[NSString stringWithFormat:@"Remove %@ · %u %@",pair[0],n,n==1?@"match":@"matches"];
                empty.buttonProperties.primaryAction=remove;empty.secondaryText=nil;
            }
        }
    }
    UIBarButtonItem *item=filterButton?:self.navigationItem.rightBarButtonItem;
    item.image=count?nil:[UIImage systemImageNamed:@"line.3.horizontal.decrease.circle"];
    item.title=count?[NSString stringWithFormat:@"Filters (%lu)",(unsigned long)count]:nil;
    item.accessibilityLabel=item.title?:@"Filters";
    activeFilters.frame=CGRectMake(0,CGRectGetMaxY(search.frame),header.bounds.size.width,count?height:0);
    activeFilters.contentSize=CGSizeMake(x+8,height);activeFilters.hidden=!count;
    CGRect frame=header.frame;frame.size.height=CGRectGetMaxY(activeFilters.frame);
    if(showResults){
        // Find includes the page title. The outline only filters its children.
        showResults.hidden=!listing || !resultCount || (self.here && resultCount==1 && [self keyAt:[NSIndexPath indexPathForRow:0 inSection:0]]==self.root);
        if(!showResults.hidden){
            CGFloat height=MAX(44,ceil([showResults sizeThatFits:CGSizeMake(frame.size.width,CGFLOAT_MAX)].height));
            showResults.frame=CGRectMake(0,frame.size.height,frame.size.width,height);
            frame.size.height+=height;
        }
    }
    if(frame.size.height!=header.frame.size.height){header.frame=frame;self.tableView.tableHeaderView=header;}
}
- (void)filter {
    self.query=[search.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if(!actionsOnly)self.here=search.showsScopeBar && search.selectedScopeButtonIndex==1;
    BOOL prefix=!literalQuery && [self.query hasPrefix:@">"];
    BOOL commands=self.availableActions && (browsingActions || prefix);
    if(commands!=actionsOnly){
        actionsOnly=commands;
        self.title=commands?@"Actions":@"Find";
        search.placeholder=commands?@"Search actions":@"Search notes or actions";
        actionButton.image=[UIImage systemImageNamed:commands?@"magnifyingglass":@"bolt"];
        actionButton.accessibilityLabel=commands?@"Search notes":@"Search actions";
        self.navigationItem.rightBarButtonItems=commands?@[actionButton]:@[filterButton,actionButton];
        search.showsScopeBar=!commands && branchTitle!=nil;
        [search sizeToFit];
    }
    actionCount=groupedCount=0;
    BOOL needsTarget=NO,missingSources=NO;
    if(self.availableActions && (actionsOnly || self.query.length>=2)){
        NSString *term=prefix?[self.query substringFromIndex:1]:self.query;
        NSData *input=[term dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint16_t empty=0;
        // A note search should never offer an immediate structural change.
        uint32_t available=actionsOnly?self.availableActions:self.availableActions&~((1u<<25)|(1u<<26)|(1u<<27)|(1u<<28));
        uint32_t count=blood_ios_actions(input.bytes?:&empty,input.length/2,available,actionIDs,32);
        actionCount=MIN(actionsOnly?32:3,count);
        if(actionsOnly && ![term stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)
            while(groupedCount<actionCount && (blood_ios_target_actions()&(1u<<actionIDs[groupedCount])))groupedCount++;
        if(!count && !self.actionTarget && input.length)
            needsTarget=blood_ios_actions(input.bytes,input.length/2,blood_ios_target_actions(),actionIDs,32)>0;
    }
    listing=actionsOnly || self.query.length>0;
    uint32_t total=0,inside=0;
    NSMutableArray *sections=[NSMutableArray array], *names=[NSMutableArray array];
    if(self.linkingFrom){
        // Ask the inline completer for the same linkable sources without
        // committing a partial token if the user dismisses this sheet.
        NSData *data=[[@"[[" stringByAppendingString:self.query] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint32_t options[25];
        uint32_t count=blood_ios_suggest(self.book,self.linkingFrom,data.bytes,data.length/2,data.length/2,0,options,25);
        NSMutableArray *ids=[NSMutableArray array];
        for(uint32_t i=0;i<count;i++)if(options[1+2*i]==1)[ids addObject:@(options[2+2*i])];
        [sections addObject:ids];[names addObject:self.query.length?@"Matching notes":@"Suggested notes"];
        listing=NO;
        UIContentUnavailableConfiguration *empty=nil;
        if(!ids.count){
            empty=[UIContentUnavailableConfiguration emptyConfiguration];
            empty.text=@"No matching notes";empty.secondaryText=@"Search for another note in this outline.";
        }
        [self showEmptyResults:empty];
        groups=sections;labels=names;[self.tableView reloadData];
        [self.tableView setContentOffset:CGPointMake(0,-self.tableView.adjustedContentInset.top) animated:NO];
        return;
    }else if(actionsOnly){
        resultCount=0;
    }else if(listing){
        uint16_t empty=0;
        NSData *data=[self.query dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        missingSources=blood_ios_missing_sources(data.bytes?:&empty,data.length/2);
        total=blood_ios_find(self.book,0,data.bytes?:&empty,data.length/2,matches.mutableBytes,matches.length/4);
        if(self.writableOnly){
            const uint32_t *rows=indexData.bytes;
            uint32_t *hits=matches.mutableBytes,kept=0;
            for(uint32_t j=0;j<total;j++)if(blood_ios_can_insert(self.book,rows[hits[j]*4],3))hits[kept++]=hits[j];
            total=kept;
        }
        // Preorder keeps the branch contiguous, even when its parent is folded.
        if(branchTitle){
            uint32_t start=[byKey[@(self.root)] unsignedIntValue],end=((const uint32_t *)indexData.bytes)[4*start+3];
            uint32_t *hits=matches.mutableBytes;
            for(uint32_t j=0;j<total;j++)if(hits[j]>=start && hits[j]<end){
                if(self.here)hits[inside]=hits[j];
                inside++;
            }
        }
        resultCount=self.here?inside:total;
        if(resultCount){
            NSString *count=[NSString stringWithFormat:@"%u %@",resultCount,resultCount==1?@"match":@"matches"];
            if(missingSources)count=[count stringByAppendingString:@" · This copy excludes private source links."];
            else if(!self.masked && [self.query hasPrefix:@"from:"]){
                uint32_t key=[self keyAt:[NSIndexPath indexPathForRow:0 inSection:0]];
                unichar buf[512];uint32_t len=blood_ios_creator(self.book,key,1,buf,512);
                if(len && [self.query isEqual:[[NSString alloc] initWithCharacters:buf length:len]]){
                    len=blood_ios_creator(self.book,key,2,buf,512);
                    if(len)count=[NSString stringWithFormat:@"%@ · %@",[[NSString alloc] initWithCharacters:buf length:len],count];
                }
            }
            [names addObject:count];
        }
        [sections addObject:@[]];
    }else{
        NSMutableSet *seen=[NSMutableSet set];
        const uint32_t *rows=indexData.bytes;
        NSUInteger start=self.here?[byKey[@(self.root)] unsignedIntegerValue]:0;
        NSUInteger stop=self.here?rows[4*start+3]:indexData.length/16;
        if(self.choosing && !self.requireParent){[names addObject:@"Outline"];[sections addObject:self.hideToday?@[@0]:@[@(TodayDestination),@0]];}
        for(NSString *name in @[@"Bookmarks",@"Recent"]){
            NSMutableArray *ids=[NSMutableArray array];
            for(NSNumber *key in ([name isEqual:@"Recent"]?self.recent:self.stars)){
                NSUInteger index=[byKey[key] unsignedIntegerValue];
                if(!byKey[key] || index<start || index>=stop || [seen containsObject:key])continue;
                if(self.writableOnly && !blood_ios_can_insert(self.book,key.unsignedIntValue,3))continue;
                [ids addObject:key];[seen addObject:key];
            }
            if(ids.count){[sections addObject:ids];[names addObject:name];}
        }
        if(self.choosing || !sections.count){
            NSMutableArray *roots=[NSMutableArray array];
            for(NSUInteger i=start;i<stop;i=rows[4*i+3]){
                uint32_t key=rows[4*i];
                if(![seen containsObject:@(key)] && (!self.writableOnly || blood_ios_can_insert(self.book,key,3)))[roots addObject:@(key)];
            }
            if(roots.count){[sections addObject:roots];[names addObject:self.here?@"This branch":@"In Home"];}
        }
    }
    NSMutableArray *found=[NSMutableArray array];
    if(self.saved.count && !self.masked && !actionsOnly){
        NSData *input=[self.query dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        for(NSDictionary *row in self.saved){
            NSData *name=[row[@"name"] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            NSData *query=[row[@"query"] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            if(!input.length || blood_ios_saved_match(input.bytes,input.length/2,name.bytes,name.length/2,query.bytes,query.length/2))[found addObject:row];
        }
    }
    shortcuts=found;
    labels=names; groups=sections;
    if(branchTitle && !actionsOnly){
        search.scopeButtonTitles=listing?@[[NSString stringWithFormat:@"Home · %u",total],[NSString stringWithFormat:@"%@ · %u",branchTitle,inside]]:@[@"Home",branchTitle];
        search.selectedScopeButtonIndex=self.here?1:0;
    }
    UIContentUnavailableConfiguration *empty=nil;
    if(listing && !resultCount && !shortcuts.count && !actionCount){
        empty=[UIContentUnavailableConfiguration emptyConfiguration]; empty.text=actionsOnly?@"No matching actions":total?@"No matches in this branch":@"No matches anywhere";
        if(total){
            __weak OutlineFind *owner=self;
            empty.button.title=[NSString stringWithFormat:@"Show %u in Home",total];
            empty.buttonProperties.primaryAction=[UIAction actionWithHandler:^(UIAction *a){
                OutlineFind *picker=owner;if(!picker)return;
                picker->search.selectedScopeButtonIndex=0;[picker filter];
            }];
        }else if(missingSources){
            empty.text=@"This copy excludes private source links";
            empty.secondaryText=@"Try from:amp to find notes created by Amp.";
            empty.secondaryTextProperties.color=DetailInk();
            empty.button.title=@"Clear search";
            __weak OutlineFind *owner=self;
            empty.buttonProperties.primaryAction=[UIAction actionWithHandler:^(UIAction *a){
                OutlineFind *picker=owner;if(!picker || picker->search.searchTextField.markedTextRange)return;
                picker->search.text=@"";[picker filter];[picker->search becomeFirstResponder];
            }];
        }else if(needsTarget){
            empty.text=@"Choose a bullet first";
            empty.secondaryText=@"Close Find, tap the bullet’s text, then open Find again.";
        }else empty.secondaryText=@"Try a different search.";
    }
    [self updateFilters:empty];
    [self showEmptyResults:empty];
    [self.tableView reloadData];
    [self.tableView setContentOffset:CGPointMake(0,-self.tableView.adjustedContentInset.top) animated:NO];
}
// A centered overlay can cover the query when the keyboard is open.
- (void)showEmptyResults:(UIContentUnavailableConfiguration *)empty {
    self.tableView.tableFooterView=empty?[empty makeContentView]:nil;
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    UIView *foot=self.tableView.tableFooterView;
    if(!foot)return;
    CGFloat width=self.tableView.bounds.size.width;
    CGFloat height=ceil([foot systemLayoutSizeFittingSize:CGSizeMake(width,0) withHorizontalFittingPriority:UILayoutPriorityRequired verticalFittingPriority:UILayoutPriorityFittingSizeLevel].height);
    if(width!=foot.bounds.size.width || height!=foot.bounds.size.height){
        foot.frame=CGRectMake(0,0,width,height);self.tableView.tableFooterView=foot;
    }
}
// Keep real note indices separate from shortcuts, including keyboard Return
// and returning from a search result. A shortcut only refills the search box.
- (NSInteger)numberOfSectionsInTableView:(UITableView *)t {return groups.count+!!shortcuts.count+!!groupedCount+(actionCount>groupedCount);}
- (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s {
    if(s>=groups.count+!!shortcuts.count)return groupedCount && s==groups.count+!!shortcuts.count?groupedCount:actionCount-groupedCount;
    if(s==groups.count)return shortcuts.count;
    return listing?resultCount:groups[s].count;
}
- (void)tableView:(UITableView *)t willDisplayHeaderView:(UIView *)view forSection:(NSInteger)s {
    ((UITableViewHeaderFooterView *)view).textLabel.textColor=DetailInk();
}
- (NSString *)tableView:(UITableView *)t titleForHeaderInSection:(NSInteger)s {
    if(groupedCount)return s==0?[@"On: " stringByAppendingString:self.actionTarget]:@"Other actions";
    if(s==groups.count+!!shortcuts.count)return actionsOnly?nil:@"Actions";
    if(s==groups.count)return UIContentSizeCategoryIsAccessibilityCategory(t.traitCollection.preferredContentSizeCategory)?@"Saved filters":@"Saved filters · On this iPhone";
    return s<labels.count?labels[s]:nil;
}
- (uint64_t)keyAt:(NSIndexPath *)p {
    if(!listing)return groups[p.section][p.row].unsignedLongLongValue;
    uint32_t i=((const uint32_t *)matches.bytes)[p.row];
    return ((const uint32_t *)indexData.bytes)[4*i];
}
- (NSString *)nameAt:(uint32_t)i {
    uint32_t d[5];
    if(self.masked)return @"Hidden note";
    if(!blood_ios_row(self.book,i,true,buffer.mutableBytes,16384,d,5))return @"Untitled";
    return [[NSString alloc] initWithCharacters:buffer.bytes length:d[0]];
}
- (void)editShortcut:(NSDictionary *)row remove:(BOOL)remove {
    if(search.searchTextField.markedTextRange || self.presentedViewController)return;
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:remove?@"Remove saved filter?":@"Rename filter" message:remove?row[@"name"]:row[@"query"] preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    __weak UIAlertController *dialog=ask;
    UIAlertAction *save=[UIAlertAction actionWithTitle:remove?@"Remove":@"Save" style:remove?UIAlertActionStyleDestructive:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        NSMutableArray *next=self.saved.mutableCopy;
        NSUInteger index=[next indexOfObjectIdenticalTo:row];if(index==NSNotFound)return;
        if(remove)[next removeObjectAtIndex:index];
        else{
            NSString *name=[dialog.textFields.firstObject.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if(!name.length || name.length>512)return;
            NSMutableDictionary *renamed=row.mutableCopy;renamed[@"name"]=name;next[index]=renamed;
        }
        if(!WriteFilters(self.saved,next)){self.navigationItem.prompt=@"Couldn’t save changes on this iPhone";return;}
        self.navigationItem.prompt=nil;self.savedChanged();[self filter];
    }];
    if(!remove)[ask addTextFieldWithConfigurationHandler:^(UITextField *field){
        field.text=row[@"name"];field.accessibilityLabel=@"Filter name";
        [field addAction:[UIAction actionWithHandler:^(UIAction *event){
            NSString *name=[[(UITextField *)event.sender text] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            save.enabled=name.length>0 && name.length<=512;
        }] forControlEvents:UIControlEventEditingChanged];
    }];
    [ask addAction:save];[self presentViewController:ask animated:YES completion:nil];
}
- (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
    if(p.section>=groups.count+!!shortcuts.count){
        uint32_t command=actionIDs[p.row+(p.section?groupedCount:0)];uint16_t title[64];
        uint32_t n=blood_ios_action_title(command,title,64);
        NSArray *symbols=@[@"",@"square.and.pencil",@"calendar",@"arrow.down.right.and.arrow.up.left",@"arrow.up.left.and.arrow.down.right",@"checkmark.circle",@"checkmark.circle",@"viewfinder",@"viewfinder",@"doc.on.doc",@"lock",@"lock.open",@"arrow.up.left.and.arrow.down.right",@"folder",@"square.on.square",@"circle.lefthalf.filled",@"bookmark",@"bookmark.slash",@"timer",@"trash",@"puzzlepiece.extension",@"play.rectangle",@"clock.arrow.circlepath",@"arrow.uturn.backward",@"arrow.uturn.forward",@"arrow.up",@"arrow.down",@"calendar.badge.plus",@"square.on.square"];
        UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:nil];
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        line.image=[UIImage systemImageNamed:symbols[command]];line.imageProperties.tintColor=AccentInk();
        line.text=[[NSString alloc] initWithCharacters:title length:MIN(n,64)];line.textProperties.numberOfLines=0;
        if(blood_ios_target_actions()&(1u<<command)){
            if(groupedCount)cell.accessibilityHint=[@"On " stringByAppendingString:self.actionTarget];
            else line.secondaryText=self.actionTarget;
        }
        if(command==3 || command==4 || command==21)line.secondaryText=self.actionPage;
        if(command==9)line.secondaryText=[self.actionPage stringByAppendingString:@" · Includes hidden bullets"];
        line.secondaryTextProperties.numberOfLines=0;
        cell.contentConfiguration=line;cell.accessibilityTraits|=UIAccessibilityTraitButton;return cell;
    }
    if(p.section==groups.count){
        NSDictionary *row=shortcuts[p.row];
        UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:nil];
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        line.image=[UIImage systemImageNamed:@"pin.fill"];line.imageProperties.tintColor=AccentInk();
        line.text=row[@"name"];line.textProperties.numberOfLines=2;
        if(![row[@"name"] isEqual:row[@"query"]])line.secondaryText=row[@"query"];
        line.secondaryTextProperties.color=DetailInk();
        cell.contentConfiguration=line;cell.accessibilityTraits|=UIAccessibilityTraitButton;
        cell.accessibilityHint=@"Fills in the search. Saved on this iPhone only.";
        UIButton *actions=[UIButton buttonWithType:UIButtonTypeSystem];actions.frame=CGRectMake(0,0,44,44);
        [actions setImage:[UIImage systemImageNamed:@"ellipsis"] forState:UIControlStateNormal];
        actions.accessibilityLabel=[@"Options for " stringByAppendingString:row[@"name"]];
        __weak OutlineFind *owner=self;
        UIAction *rename=[UIAction actionWithTitle:@"Rename" image:[UIImage systemImageNamed:@"pencil"] identifier:nil handler:^(UIAction *a){[owner editShortcut:row remove:NO];}];
        UIAction *remove=[UIAction actionWithTitle:@"Remove saved filter" image:[UIImage systemImageNamed:@"pin.slash"] identifier:nil handler:^(UIAction *a){[owner editShortcut:row remove:YES];}];
        remove.attributes=UIMenuElementAttributesDestructive;
        actions.showsMenuAsPrimaryAction=YES;actions.menu=[UIMenu menuWithChildren:@[rename,remove]];cell.accessoryView=actions;
        return cell;
    }
    UITableViewCell *cell=[t dequeueReusableCellWithIdentifier:@"result"]?:[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:@"result"];
    uint64_t key=[self keyAt:p];uint32_t i=[byKey[@(key)] unsignedIntValue];
    const uint32_t *rows=indexData.bytes;
    UIListContentConfiguration *content=cell.defaultContentConfiguration;
    content.text=key==TodayDestination?@"Today":key?[self nameAt:i]:@"Home";
    content.textProperties.numberOfLines=2;
    BOOL completed=NO;
    if((listing || self.backlinks) && !self.masked && !self.occurrence){
        uint32_t d[5];uint16_t caption[16384];
        if(blood_ios_row(self.book,i,false,buffer.mutableBytes,16384,d,5)){
            completed=d[3]!=0;
            uint32_t len=blood_ios_caption(self.book,buffer.bytes,d[0],caption,16384);
            NSString *body=[[NSString alloc] initWithCharacters:caption length:len];
            if(self.backlinks && body.length)content.text=body;
            NSRange match=[body rangeOfString:self.query?:@"" options:NSCaseInsensitiveSearch];
            // Blood decides membership. Find a literal excerpt for mixed text and filters.
            if(match.location==NSNotFound && !self.backlinks){
                for(NSString *word in [self.query componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]){
                    if([word hasPrefix:@"-"] || [word isEqual:@"OR"] || [word hasPrefix:@"is:"])continue;
                    NSString *term=[word stringByReplacingOccurrencesOfString:@"\"" withString:@""];
                    if(!term.length)continue;
                    NSRange found=[body rangeOfString:term options:NSCaseInsensitiveSearch];
                    if(found.location!=NSNotFound){match=found;if([body rangeOfString:@"\n" options:0 range:NSMakeRange(0,found.location)].location!=NSNotFound)break;}
                }
            }
            if(match.location!=NSNotFound){
                NSUInteger start,end;
                [body getLineStart:&start end:NULL contentsEnd:&end forRange:match];
                NSUInteger begin=match.location-start>28?match.location-16:start;
                NSRange span=[body rangeOfComposedCharacterSequencesForRange:NSMakeRange(begin,MIN(end,NSMaxRange(match)+45)-begin)];
                NSString *excerpt=[[body substringWithRange:span] stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
                NSMutableAttributedString *title=[[NSMutableAttributedString alloc] initWithString:excerpt];
                [title addAttribute:NSBackgroundColorAttributeName value:[UIColor.systemBlueColor colorWithAlphaComponent:.18] range:NSMakeRange(match.location-span.location,match.length)];
                if(span.location>start)[title insertAttributedString:[[NSAttributedString alloc] initWithString:@"…"] atIndex:0];
                if(NSMaxRange(span)<end)[title appendAttributedString:[[NSAttributedString alloc] initWithString:@"…"]];
                if(start){
                    NSString *name=content.text;
                    if(name.length>32)name=[[name substringWithRange:[name rangeOfComposedCharacterSequencesForRange:NSMakeRange(0,30)]] stringByAppendingString:@"…"];
                    [title insertAttributedString:[[NSAttributedString alloc] initWithString:[name stringByAppendingString:@"\n"] attributes:@{NSFontAttributeName:[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline]}] atIndex:0];
                    content.textProperties.numberOfLines=4;
                }
                content.attributedText=title;
            }
        }
    }
    if(key && key!=TodayDestination){
        NSMutableArray *path=[NSMutableArray array];
        uint32_t depth=rows[4*i+1];
        while(i && depth && path.count<3){
            i--; if(rows[4*i+1]>=depth)continue;
            [path insertObject:[self nameAt:i] atIndex:0]; depth--;
        }
        [path insertObject:depth?@"…":@"Home" atIndex:0];
        content.secondaryText=[path componentsJoinedByString:@" › "];
        content.secondaryTextProperties.numberOfLines=1;
        content.secondaryTextProperties.lineBreakMode=NSLineBreakByTruncatingHead;
        content.secondaryTextProperties.color=DetailInk();
    }
    content.image=[UIImage systemImageNamed:key==TodayDestination?@"calendar":!key?@"house":[self.stars containsObject:@(key)]?@"star.fill":@"circle.fill"];
    content.imageProperties.reservedLayoutSize=CGSizeMake(24,0);
    if(key && key!=TodayDestination && ![self.stars containsObject:@(key)])content.imageProperties.preferredSymbolConfiguration=[UIImageSymbolConfiguration configurationWithPointSize:8];
    content.imageProperties.tintColor=UIColor.secondaryLabelColor;
    if((listing || self.backlinks) && !self.occurrence){
        uint32_t policy=blood_ios_row_policy(self.book,(uint32_t)key);
        BOOL mirror=policy&4,shared=policy && blood_ios_occurrences(self.book,(uint32_t)key)>1;
        if(completed){
            NSMutableAttributedString *label=[content.attributedText mutableCopy]?:[[NSMutableAttributedString alloc] initWithString:content.text];
            [label addAttribute:NSStrikethroughStyleAttributeName value:@(NSUnderlineStyleSingle) range:NSMakeRange(0,label.length)];
            content.attributedText=label;content.textProperties.color=UIColor.secondaryLabelColor;
        }
        if(mirror||shared||completed||(policy&2)){
            content.image=[UIImage systemImageNamed:mirror?@"square.on.square":(policy&2)?@"lock":shared?@"doc.text":@"checkmark.circle"];
            content.imageProperties.preferredSymbolConfiguration=[UIImageSymbolConfiguration configurationWithPointSize:17];
            NSMutableArray *details=[NSMutableArray array];
            if(shared)[details addObject:mirror?@"Mirror":@"Source"];
            if(policy&2)[details addObject:@"Locked"];
            if(details.count){
                [details addObject:content.secondaryText];
                content.secondaryText=[details componentsJoinedByString:@" · "];
                content.secondaryTextProperties.numberOfLines=2;
            }
            if(mirror)content.imageProperties.tintColor=UIColor.systemBlueColor;
        }
    }
    BOOL largeText=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    if(largeText && !self.occurrence){
        if(content.attributedText){
            NSMutableAttributedString *title=content.attributedText.mutableCopy;
            NSMutableParagraphStyle *style=[NSMutableParagraphStyle new];
            style.lineBreakStrategy=NSLineBreakStrategyNone;
            [title addAttribute:NSParagraphStyleAttributeName value:style range:NSMakeRange(0,title.length)];
            content.attributedText=title;
        }
        content.textProperties.numberOfLines=0;
        content.textProperties.lineBreakMode=NSLineBreakByWordWrapping;
        content.secondaryTextProperties.numberOfLines=2;
        content.secondaryTextProperties.lineBreakMode=NSLineBreakByTruncatingTail;
        content.secondaryTextProperties.alignment=UIListContentTextAlignmentNatural;
    }
    cell.contentConfiguration=content;cell.accessoryType=self.choosing||largeText?UITableViewCellAccessoryNone:UITableViewCellAccessoryDisclosureIndicator;
    if(self.occurrence){
        BOOL here=key==self.occurrence;
        content.text=content.secondaryText;
        content.textProperties.lineBreakMode=NSLineBreakByTruncatingHead;
        uint32_t ordinal=((const uint32_t *)ordinals.bytes)[[byKey[@(key)] unsignedIntValue]]+1;
        content.secondaryText=[NSString stringWithFormat:@"%@ · Item %u%@",p.row?@"Mirror":@"Source",ordinal,here?@" · Here":@""];
        content.image=[UIImage systemImageNamed:p.row?@"square.on.square":@"doc.text"];
        content.imageProperties.preferredSymbolConfiguration=[UIImageSymbolConfiguration configurationWithPointSize:17];
        cell.accessoryType=here?UITableViewCellAccessoryCheckmark:UITableViewCellAccessoryDisclosureIndicator;
        cell.contentConfiguration=content;
    }
    return cell;
}
- (void)tableView:(UITableView *)t didSelectRowAtIndexPath:(NSIndexPath *)p {
    [t deselectRowAtIndexPath:p animated:YES];
    if(p.section>=groups.count+!!shortcuts.count){
        NSUInteger index=p.row+(p.section?groupedCount:0);
        if(search.searchTextField.markedTextRange || index>=actionCount)return;
        uint32_t command=actionIDs[index];
        [self dismissViewControllerAnimated:YES completion:^{self.runAction(command);}];return;
    }
    if(p.section==groups.count){
        if(search.searchTextField.markedTextRange)return;
        [search resignFirstResponder];
        literalQuery=YES;search.text=shortcuts[p.row][@"query"];[self filter];
        UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,search.searchTextField);return;
    }
    uint64_t key=[self keyAt:p];
    if(self.choosing)self.open(key,nil,NO);
    else [self dismissViewControllerAnimated:YES completion:^{ self.open(key,self.query,self.here); }];
}
@end
