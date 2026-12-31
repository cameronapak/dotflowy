// Imported by Editor.h after SheetAction. Only the caller mutates the notebook.
@interface MoveDestination : NSObject
@property(nonatomic) uint32_t key;
@property(nonatomic) BOOL completed, starred, containsNote, containsSource;
@property(nonatomic,copy) NSString *label;
@property(nonatomic,strong) MoveDestination *parent;
@end

@implementation MoveDestination
- (NSString *)breadcrumb {
    // Build paths only for displayed cells, even for deeply nested notebooks.
    NSMutableArray *parts = [NSMutableArray array];
    MoveDestination *ancestor = self.parent;
    while (ancestor && parts.count < 3) {
        [parts insertObject:ancestor.label atIndex:0];
        ancestor = ancestor.parent;
    }
    [parts insertObject:ancestor ? @"…" : @"Home" atIndex:0];
    return [parts componentsJoinedByString:@" › "];
}
@end

static NSMutableDictionary<NSNumber *,NSArray<NSNumber *> *> *MoveSessionRecents;

@interface MoveDestinationList : UITableViewController <UISearchResultsUpdating>
@property(nonatomic,copy) uint32_t (^moveInside)(uint32_t, NSString *);
@property(nonatomic) BOOL mirroring;
@property(nonatomic) BOOL shared;
@end

@implementation MoveDestinationList {
    NSString *defaultsKey, *query;
    BOOL imported, multiple, browsing, includesLock;
    NSArray<MoveDestination *> *others;
    uint32_t currentParent;
    NSNumber *session;
    NSArray<NSNumber *> *history;
    NSArray<MoveDestination *> *destinations, *matches;
    NSMutableArray<NSArray<MoveDestination *> *> *groups;
    NSMutableArray<NSString *> *headings;
}

- (void)loadBook:(uint64_t)book first:(uint32_t)first last:(uint32_t)last selection:(NSData *)keys recentsKey:(NSString *)key bookmarks:(NSArray<NSNumber *> *)stars masked:(BOOL)masked {
    // Separate picks can have unrelated siblings in the gap. Only Blood's
    // destination mask can exclude all selected branches without losing it.
    uint32_t span[2]={UINT32_MAX,UINT32_MAX}, dummy = 0;
    multiple=keys.length>4;
    if (!multiple && !blood_ios_selection(book,first,last,span,2)) return;
    defaultsKey = key.copy;
    session = @(book);
    history = key ? [NSUserDefaults.standardUserDefaults arrayForKey:key] : MoveSessionRecents[session];
    uint32_t count = blood_ios_index(book,&dummy,0);
    imported = blood_ios_row_policy(book,0)!=0;
    uint32_t branch[4];
    if(multiple)currentParent=UINT32_MAX;
    else if(imported&&blood_ios_scope(book,first,branch,4))currentParent=branch[3];
    NSMutableData *choices=imported?[NSMutableData dataWithLength:count+1]:nil;
    if(keys){
        if(!imported || blood_ios_group_destinations(book,keys.bytes,keys.length/4,self.mirroring,choices.mutableBytes,count+1)!=count+1)return;
        const uint32_t *roots=keys.bytes;
        for(NSUInteger i=0;i<keys.length/4;i++)if(blood_ios_lock_owner(book,roots[i])){includesLock=YES;break;}
    }else if(imported && !(self.mirroring?blood_ios_mirror_destinations(book,first,choices.mutableBytes,count+1):blood_ios_destinations(book,first,choices.mutableBytes,count+1)))return;
    const uint8_t *allowed=choices.bytes;
    NSMutableData *index = [NSMutableData dataWithLength:count*16];
    blood_ios_index(book,index.mutableBytes,count*4);
    const uint32_t *rows = index.bytes;
    NSMutableData *buffer = [NSMutableData dataWithLength:16384*sizeof(unichar)];
    NSMutableArray<MoveDestination *> *parents = [NSMutableArray array];
    NSMutableArray *all = [NSMutableArray array];
    NSMutableDictionary *byID = [NSMutableDictionary dictionary];
    NSSet *bookmarks=[NSSet setWithArray:stars];
    NSMutableSet *priority=bookmarks.mutableCopy;
    if(history)[priority addObjectsFromArray:history];
    NSMutableArray *other=[NSMutableArray array];
    groups=[NSMutableArray array]; headings=[NSMutableArray array];
    MoveDestination *current=nil;
    BOOL movingMirror=imported && !self.mirroring && blood_ios_mirror_source(book,first);
    NSMutableData *positions=!multiple && (self.mirroring || movingMirror)?[NSMutableData dataWithLength:count*sizeof(uint32_t)]:nil;
    uint32_t places=positions?blood_ios_places(book,first,positions.mutableBytes,count):0;
    const uint32_t *indices=positions.bytes;
    NSMutableIndexSet *occurrences=[NSMutableIndexSet indexSet];
    for(uint32_t i=0;i<places;i++)[occurrences addIndex:indices[i]];
    MoveDestination *home=nil;
    if(imported && allowed[count] && (!self.shared || self.mirroring || currentParent)){
        home=[MoveDestination new];home.label=@"Home";
        [all addObject:home];
        if(!currentParent)current=home;
        else {[groups addObject:@[home]];[headings addObject:@""];}
    }
    // Imported copies support hidden destinations. Local moves require a
    // visible anchor, so skip children of folded branches there.
    for (uint32_t i=0; i<count; i=!imported && rows[4*i+2]?rows[4*i+3]:i+1) {
        if (i>span[0] && i<span[1]) continue;
        uint32_t depth = rows[4*i+1], info[5];
        while (parents.count > depth) [parents removeLastObject];
        if(places && [occurrences containsIndex:i] && (!movingMirror || i!=span[0])){
            MoveDestination *parent=parents.lastObject?:home;
            parent.containsNote=YES;
            if(i==indices[0])parent.containsSource=YES;
        }
        if(i==span[0])continue;
        MoveDestination *item = [MoveDestination new];
        item.key = rows[4*i];
        item.parent = parents.lastObject;
        [parents addObject:item];
        if (!blood_ios_row(book,i,true,buffer.mutableBytes,buffer.length/2,info,5)) {
            item.label = @"Long row";
            continue;
        }
        const unichar *units = buffer.bytes;
        NSUInteger length = 0;
        while (length<info[0] && units[length]!='\n' && units[length]!='\r') length++;
        item.label = masked ? [NSString stringWithFormat:@"Note %u",item.key] : length ? [[NSString alloc] initWithCharacters:units length:length] : @"Untitled";
        item.completed=info[3]!=0;
        // Inside inserts at i+1. Only the immediate predecessor can leave the
        // selection in place; let Blood decide that one cross-parent case.
        if (imported ? !allowed[i] : i+1==span[0] && !blood_ios_can_move(book,first,last,item.key,3)) continue;
        if(self.shared && ((!self.mirroring && item.key==currentParent) || (blood_ios_row_policy(book,item.key)&6)))continue;
        [all addObject:item];
        item.starred=[bookmarks containsObject:@(item.key)];
        if(imported && item.key==currentParent){current=item;continue;}
        if ([priority containsObject:@(item.key)]) byID[@(item.key)] = item;
        else [other addObject:item];
    }
    for(NSString *heading in @[@"Bookmarks",self.mirroring?@"Recently mirrored to":@"Recently moved to"]){
        NSMutableArray *resolved = [NSMutableArray array];
        for (NSNumber *rowID in ([heading isEqual:@"Bookmarks"]?stars:history)) {
            if (!byID[rowID]) continue;
            [resolved addObject:byID[rowID]];
            [byID removeObjectForKey:rowID];
        }
        if(resolved.count){[headings addObject:heading];[groups addObject:resolved];}
    }
    if(imported && other.count && (groups.count || current))others=other;
    else if(other.count || (!groups.count&&!current)){
        [headings addObject:groups.count?@"Other destinations":@"Destinations"];[groups addObject:other];
    }
    if(current){[groups addObject:@[current]];[headings addObject:@"Current location"];}
    if(others){[groups addObject:others];[headings addObject:@"Other destinations"];}
    matches = destinations = all;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    if(!self.title)self.title = imported?@"Move to":@"Move inside";
    if(self.shared)self.navigationItem.prompt=self.mirroring?@"Sync to share this mirror.":@"Move to the end. Sync to share this change.";
    __weak MoveDestinationList *owner = self;
    UIButton *close = SheetAction(@"Cancel",@"xmark",NO,^{
        [owner.navigationController.presentingViewController dismissViewControllerAnimated:YES completion:nil];
    });
    self.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithCustomView:close];
    UISearchController *search = [[UISearchController alloc] initWithSearchResultsController:nil];
    search.obscuresBackgroundDuringPresentation = NO;
    search.hidesNavigationBarDuringPresentation = NO;
    search.searchBar.placeholder = imported?@"Search destinations":@"Search or create a destination";
    search.searchResultsUpdater = self;
    self.definesPresentationContext = YES;
    self.navigationItem.searchController = search;
    self.navigationItem.hidesSearchBarWhenScrolling = NO;
    [self.tableView registerClass:UITableViewCell.class forCellReuseIdentifier:@"destination"];
}

- (void)updateSearchResultsForSearchController:(UISearchController *)controller {
    NSString *text = [controller.searchBar.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
    if ([query isEqualToString:text]) return;
    query = text;
    matches = destinations;
    if (query.length) {
        NSMutableArray *found = [NSMutableArray array];
        for (MoveDestination *item in destinations) {
            if ([item.label localizedStandardContainsString:query]) [found addObject:item];
        }
        matches = found;
    }
    [self.tableView reloadData];
    [self.tableView setContentOffset:CGPointMake(0,-self.tableView.adjustedContentInset.top) animated:NO];
}

- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {
    if(!destinations)return 1;
    return query.length ? (imported?1:2) : groups.count;
}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    if (!destinations) return 0;
    if(query.length)return !imported && !section ? 1 : matches.count;
    if(!browsing && groups[section]==others)return 1;
    return groups[section].count;
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if (!destinations) return self.mirroring?@"Can’t add another mirror here.":imported?@"This selection can’t move here.":@"Selection unavailable";
    if(imported && !matches.count)return query.length?@"No matches":@"No available destinations";
    if(imported && query.length)return @"Results";
    if (query.length) return section ? (matches.count ? @"Results" : @"No matches") : nil;
    if(!matches.count)return @"Search to create a destination";
    if(!section && !headings[section].length && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))return nil;
    if(!section && !headings[section].length && includesLock && !self.mirroring)return @"Adds to the end. Locked bullets stay locked.";
    if(!section && !headings[section].length && (multiple || self.mirroring))return self.mirroring?@"Edits appear in every location.":@"Adds to the end in outline order.";
    if(!browsing && groups[section]==others)return nil;
    return headings[section].length ? headings[section] : nil;
}
- (MoveDestination *)destinationAt:(NSIndexPath *)path {
    if(query.length)return !imported && !path.section ? nil : matches[path.row];
    return groups[path.section][path.row];
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)path {
    UITableViewCell *cell = [tableView dequeueReusableCellWithIdentifier:@"destination" forIndexPath:path];
    if(!query.length && !browsing && groups[path.section]==others){
        UIListContentConfiguration *more=UIListContentConfiguration.cellConfiguration;
        more.text=@"Browse other destinations";more.textProperties.color=self.view.tintColor;
        more.image=[UIImage systemImageNamed:@"chevron.down"];
        cell.contentConfiguration=more;return cell;
    }
    MoveDestination *item = [self destinationAt:path];
    UIListContentConfiguration *content = UIListContentConfiguration.subtitleCellConfiguration;
    content.text = item ? item.label : [NSString stringWithFormat:@"Create “%@”",query];
    content.secondaryText = item.key ? [@"In " stringByAppendingString:item.breadcrumb] : @"At the top level";
    if(item && !item.key && !query.length && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)){
        if(self.mirroring)content.secondaryText=@"Edits appear everywhere.";
        else if(multiple || includesLock)content.secondaryText=includesLock?@"Adds at end. Locks stay on.":@"Adds at end.";
    }
    if(self.mirroring && item.containsNote)content.text=[@"Mirror again in " stringByAppendingString:item.label];
    else if(imported&&!self.mirroring&&item.key==currentParent)content.text=[@"Move to end of " stringByAppendingString:item.label];
    if(!self.mirroring && item.containsNote)content.secondaryText=[content.secondaryText stringByAppendingString:item.containsSource?@" · Contains the source":@" · Already has a mirror"];
    if(item.completed)content.textProperties.color=UIColor.secondaryLabelColor;
    content.textProperties.numberOfLines = 2;
    content.secondaryTextProperties.numberOfLines = item.containsNote || UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)?0:1;
    if(item && query.length){
        NSRange match=[content.text localizedStandardRangeOfString:query];
        if(match.location!=NSNotFound){
            NSMutableAttributedString *label=[[NSMutableAttributedString alloc] initWithString:content.text];
            [label addAttribute:NSBackgroundColorAttributeName value:[UIColor.systemYellowColor colorWithAlphaComponent:.24] range:match];
            content.attributedText=label;
        }
    }
    content.secondaryTextProperties.lineBreakMode = NSLineBreakByTruncatingHead;
    if (!item) content.image = [UIImage systemImageNamed:@"plus.circle"];
    else if(!item.key)content.image=[UIImage systemImageNamed:@"house"];
    else if(item.starred)content.image=[UIImage systemImageNamed:@"star.fill"];
    cell.contentConfiguration = content;
    return cell;
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(!query.length && !browsing && groups[path.section]==others){
        browsing=YES;
        [tableView reloadSections:[NSIndexSet indexSetWithIndex:path.section] withRowAnimation:UIAccessibilityIsReduceMotionEnabled()?UITableViewRowAnimationNone:UITableViewRowAnimationFade];
        return;
    }
    MoveDestination *item = [self destinationAt:path];
    uint32_t result = self.moveInside(item.key,item ? nil : query);
    if (!result) {
        self.navigationItem.prompt = self.mirroring?@"Mirror not saved. Check storage or destination.":@"Couldn’t move the selection. Try another destination.";
        return;
    }
    NSMutableArray *updated = history.mutableCopy ?: [NSMutableArray array];
    if(!imported || item.key){
        [updated removeObject:@(result)];
        [updated insertObject:@(result) atIndex:0];
    }
    while (updated.count > 5) [updated removeLastObject];
    if (defaultsKey) [NSUserDefaults.standardUserDefaults setObject:updated forKey:defaultsKey];
    else {
        if (!MoveSessionRecents) MoveSessionRecents = [NSMutableDictionary dictionary];
        MoveSessionRecents[session] = updated;
    }
    self.tableView.userInteractionEnabled = NO;
    [self.navigationController.presentingViewController dismissViewControllerAnimated:YES completion:nil];
}
@end

static UIViewController *MovePicker(uint64_t book, uint32_t first, uint32_t last, NSData *keys, NSString *recentsKey,
                                  NSArray<NSNumber *> *stars, BOOL masked, BOOL mirroring, BOOL shared,
                                  uint32_t (^perform)(uint32_t target, NSString *newTitle)) {
    MoveDestinationList *list = [[MoveDestinationList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.moveInside = perform;
    list.mirroring=mirroring;
    list.shared=shared;
    [list loadBook:book first:first last:last selection:keys recentsKey:recentsKey bookmarks:stars masked:masked];
    UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:list];
    nav.modalPresentationStyle = UIModalPresentationPageSheet;
    nav.sheetPresentationController.detents = @[UISheetPresentationControllerDetent.mediumDetent,UISheetPresentationControllerDetent.largeDetent];
    if(mirroring || blood_ios_row_policy(book,0))nav.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;
    nav.sheetPresentationController.prefersGrabberVisible = YES;
    return nav;
}
