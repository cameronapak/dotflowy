// Included in Editor: routes point into the single live Blood book. History
// holds positions only, never a stale copy of the text or a second editor.
- (NSString *)titleForKey:(uint32_t)key {
    if(!key)return @"Home";
    uint32_t info[4],d[5]; uint16_t title[16384];
    if(!blood_ios_scope(bookHandle,key,info,4))return nil;
    if(scribble)return [NSString stringWithFormat:@"Note %u",key];
    if(!blood_ios_row(bookHandle,info[0],true,title,16384,d,5))return @"Untitled";
    return [[NSString alloc] initWithCharacters:title length:d[0]];
}
- (NSDictionary *)savedFilter {
    for(NSDictionary *row in savedFilters)if([row[@"query"] compare:outlineQuery options:NSLiteralSearch]==NSOrderedSame)return row;
    return nil;
}
- (void)toggleSavedFilter {
    if(scribble || !outlineQuery.length || field.markedTextRange || !local || labCopy)return;
    if(outlineQuery.length>512){[self showReceipt:@"Shorten the search to 512 characters" key:nil];return;}
    if(!savedFilters)savedFilters=ReadFilters();
    NSDictionary *existing=[self savedFilter];
    if(existing && ![existing[@"name"] isEqual:outlineQuery]){
        UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Remove saved filter?" message:existing[@"name"] preferredStyle:UIAlertControllerStyleAlert];
        [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        [ask addAction:[UIAlertAction actionWithTitle:@"Remove" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){[self saveFilterRemoving:existing];}]];
        [self presentViewController:ask animated:YES completion:nil];return;
    }
    [self saveFilterRemoving:existing];
}
- (void)saveFilterRemoving:(NSDictionary *)existing {
    NSMutableArray *next=savedFilters.mutableCopy;
    if(existing)[next removeObjectIdenticalTo:existing];
    else [next insertObject:@{@"id":NSUUID.UUID.UUIDString,@"name":outlineQuery,@"query":outlineQuery,@"createdAt":@((int64_t)(NSDate.date.timeIntervalSince1970*1000))} atIndex:0];
    if(!WriteFilters(savedFilters,next)){[self showReceipt:@"Couldn’t update saved filters" key:nil];return;}
    [self updatePath];[self showReceipt:existing?@"Filter removed":@"Filter saved on this device" key:nil action:ViewNotice];
}
- (void)updatePath {
    if(!pathButton)return;
    backButton.hidden=!trail.count;
    backGesture.enabled=trail.count && !local.locked;
    NSString *title=rootKey?[self titleForKey:scope[3]]:@"Home";
    uint32_t day=emptyDay?:(rootKey?blood_ios_day_key(bookHandle,rootKey):0);
    BOOL daily=!(disabledPlugins&DailyOff)&&day>=10000000&&day<100000000;
    if(daily)title=[self dayLabel:day];
    spotlightButton.hidden=!spotlight;
    calendarButton.hidden=labCopy||(disabledPlugins&DailyOff);
    if(!labCopy)labCapture.hidden=spotlight && trail.count && !calendarButton.hidden && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    BOOL relayout=queryBar.hidden==!!outlineQuery;
    queryBar.hidden=!outlineQuery;
    if(outlineQuery){
        NSDictionary *shortcut=[self savedFilter];
        NSString *term=scribble?@"Hidden search":shortcut[@"name"]?:outlineQuery;
        NSString *tally=hiddenMatches?[NSString stringWithFormat:@"%u shown · %u hidden",matchCount,hiddenMatches]:[NSString stringWithFormat:@"%u %@",matchCount,matchCount==1?@"match":@"matches"];
        NSString *count=[NSString stringWithFormat:@"%@ in %@",tally,[self titleForKey:rootKey]];
        BOOL stacked=hiddenMatches && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
        if((showHidden.superview==queryBar)!=stacked){
            [showHidden removeFromSuperview];
            if(stacked)[queryBar addArrangedSubview:showHidden];
            else [queryRow insertArrangedSubview:showHidden atIndex:1];
            relayout=YES;
        }
        showHidden.hidden=!hiddenMatches;
        if(hiddenMatches){
            UIButtonConfiguration *reveal=UIButtonConfiguration.plainButtonConfiguration;
            reveal.contentInsets=NSDirectionalEdgeInsetsMake(0,stacked?14:5,0,5);
            reveal.baseForegroundColor=AccentInk();
            NSString *label=[NSString stringWithFormat:@"%u hidden",hiddenMatches];
            showHidden.contentHorizontalAlignment=stacked?UIControlContentHorizontalAlignmentLeading:UIControlContentHorizontalAlignmentCenter;
            reveal.attributedTitle=[[NSAttributedString alloc] initWithString:@"Show completed" attributes:@{NSFontAttributeName:[UIFont systemFontOfSize:stacked?20:14 weight:UIFontWeightSemibold]}];
            showHidden.configuration=reveal;showHidden.largeContentTitle=showHidden.accessibilityLabel=[@"Show completed, " stringByAppendingString:label];
            [showHidden invalidateIntrinsicContentSize];
            showHidden.accessibilityHint=@"Keeps completed bullets visible after clearing the search.";
        }
        pinFilter.hidden=scribble || !local || labCopy || local.locked;
        BOOL saved=shortcut!=nil;
        UIButtonConfiguration *pin=UIButtonConfiguration.plainButtonConfiguration;
        pin.image=[UIImage systemImageNamed:saved?@"pin.fill":@"pin"];pin.baseForegroundColor=AccentInk();
        pinFilter.configuration=pin;
        pinFilter.largeContentTitle=pinFilter.accessibilityLabel=saved?@"Unsave filter":@"Save filter";
        pinFilter.accessibilityHint=@"Saved filters are available in Find on this device.";
        UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
        config.contentInsets=NSDirectionalEdgeInsetsMake(1,14,1,0);
        config.titleLineBreakMode=config.subtitleLineBreakMode=NSLineBreakByTruncatingTail;
        config.baseForegroundColor=AccentInk();
        UIFont *nameFont=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:16 weight:UIFontWeightSemibold] maximumPointSize:24];
        UIFont *detailFont=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:13] maximumPointSize:20];
        CGFloat height=MAX(44,ceil(nameFont.lineHeight+detailFont.lineHeight)+8);
        relayout|=queryHeight.constant!=height;queryHeight.constant=height;
        config.attributedTitle=[[NSAttributedString alloc] initWithString:term attributes:@{NSFontAttributeName:nameFont}];
        config.attributedSubtitle=[[NSAttributedString alloc] initWithString:hiddenMatches&&!stacked?tally:count attributes:@{NSFontAttributeName:detailFont,NSForegroundColorAttributeName:DetailInk()}];
        queryButton.configuration=config;
        queryButton.accessibilityLabel=[NSString stringWithFormat:@"Edit search, %@, %@",term,count];
        queryButton.accessibilityHint=!scribble && ![term isEqual:outlineQuery]?outlineQuery:nil;
        queryButton.largeContentTitle=queryButton.accessibilityLabel;
    }
    if(relayout && local && saveStatus)[self updateStatus];
    if(!timerButton.hidden)[self updateFocusTitle];
    moreButton.enabled=YES;
    UIButtonConfiguration *path=UIButtonConfiguration.plainButtonConfiguration;
    path.contentInsets=NSDirectionalEdgeInsetsZero;
    path.baseForegroundColor=daily || (!rootKey && !emptyDay)?UIColor.labelColor:UIColor.secondaryLabelColor;
    path.image=[UIImage systemImageNamed:@"chevron.down" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:11 weight:UIImageSymbolWeightMedium]];
    path.imagePlacement=NSDirectionalRectEdgeTrailing; path.imagePadding=6;
    path.titleLineBreakMode=NSLineBreakByTruncatingTail;
    BOOL compact=rootKey && !daily;
    UIFont *font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:compact?15:17 weight:compact?UIFontWeightRegular:UIFontWeightSemibold] maximumPointSize:21];
    // A clipped year is ambiguous, especially when paging across New Year.
    // The strip and the page heading already show the year.
    if(daily && ![title isEqual:@"Today"]){
        NSDateFormatter *shortDate=[NSDateFormatter new];
        [shortDate setLocalizedDateFormatFromTemplate:@"MMMd"];
        title=[shortDate stringFromDate:[self dateForDay:day]];
    }
    path.attributedTitle=[[NSAttributedString alloc] initWithString:title attributes:@{NSFontAttributeName:font}];
    pathButton.configuration=path;
    pathButton.titleLabel.adjustsFontSizeToFitWidth=daily;
    pathButton.titleLabel.minimumScaleFactor=.8;
    pathButton.accessibilityLabel=[NSString stringWithFormat:@"%@, locations",daily?[self fullDay:day]:title];
    BOOL results=[trail.lastObject[@"query"] length]>0;
    BOOL returning=[trail.lastObject[@"source"] unsignedIntValue]!=0;
    BOOL places=[trail.lastObject[@"places"] unsignedIntValue]!=0;
    UIButtonConfiguration *back=backButton.configuration;
    back.image=[UIImage systemImageNamed:@"chevron.backward"];back.imagePadding=4;
    back.title=spotlight || UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)?nil:places?@"Places":returning?@"Links":results?@"Search":nil;
    back.contentInsets=NSDirectionalEdgeInsetsMake(0,10,0,10);
    backButton.configuration=back;
    backButton.accessibilityLabel=places?@"Back to places":returning?@"Back to backlinks":results?@"Back to search":@"Back";
    backButton.largeContentTitle=backButton.accessibilityLabel;
}
- (void)readBookmarks {
    uint32_t dummy=0,n=blood_ios_bookmarks(bookHandle,&dummy,0);
    [stars removeAllObjects];
    if(!n)return;
    NSMutableData *data=[NSMutableData dataWithLength:n*sizeof(uint32_t)];
    blood_ios_bookmarks(bookHandle,data.mutableBytes,n);
    for(uint32_t i=0;i<n;i++)[stars addObject:@(((const uint32_t *)data.bytes)[i])];
}
- (UIAction *)starAction:(uint32_t)key {
    BOOL on=[stars containsObject:@(key)];
    __weak Editor *owner=self;
    NSString *label=key==rootKey?(on?@"Unbookmark page":@"Bookmark page"):(on?@"Remove bookmark":@"Bookmark bullet");
    return [UIAction actionWithTitle:label image:[UIImage systemImageNamed:on?@"bookmark.slash":@"bookmark"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner; if(!e)return;
        if(e->snapshotMode && !e->labCopy){
            if(e->field.markedTextRange){[e showReceipt:@"Finish typing first" key:nil];return;}
            [e storeRow];
            if(e->local.locked || e->local.unsaved)return;
            uint64_t stamp=on?0:(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
            if(!blood_ios_set_bookmark(e->bookHandle,key,!on,stamp)){[e showReceipt:@"Couldn’t update this bookmark" key:nil];return;}
            [e saveOutline];[e readBookmarks];[e rebuildRows];
            if(!e->local.unsaved)[e showReceipt:on?@"Bookmark removed":@"Bookmarked" key:nil action:Bookmarked];
            return;
        }
        if(on)[e->stars removeObject:@(key)]; else [e->stars insertObject:@(key) atIndex:0];
        if(e->local)[NSUserDefaults.standardUserDefaults setObject:e->stars forKey:[e->local.name stringByAppendingString:@".stars"]];
        [e rebuildRows];
    }];
}
- (NSArray *)places {
    UIAction *(^place)(NSNumber *,NSString *)=^UIAction *(NSNumber *key,NSString *symbol){
        NSString *title=[self titleForKey:key.unsignedIntValue]; if(!title)return nil;
        __weak Editor *owner=self;
        return [UIAction actionWithTitle:title image:[UIImage systemImageNamed:symbol] identifier:nil handler:^(UIAction *a){[owner openBranch:key.unsignedIntValue query:nil here:NO];}];
    };
    NSMutableArray *items=[NSMutableArray array];
    if(rootKey || emptyDay)[items addObject:place(@0,@"house")];
    __weak Editor *owner=self;
    if(!labCopy && !(disabledPlugins&DailyOff)){
        [items addObject:[UIAction actionWithTitle:@"Today" image:[UIImage systemImageNamed:@"calendar"] identifier:nil handler:^(UIAction *a){[owner calendarShortcut];}]];
        [items addObject:[UIAction actionWithTitle:@"Go to date…" image:[UIImage systemImageNamed:@"calendar.badge.clock"] identifier:nil handler:^(UIAction *a){[owner pickDate];}]];
    }
    NSMutableSet *seen=[NSMutableSet setWithObject:@(rootKey)];
    uint32_t parent=emptyDay?0:scope[3],info[4];
    NSMutableArray *path=[NSMutableArray array];
    while(parent && blood_ios_scope(bookHandle,parent,info,4)){
        [seen addObject:@(parent)];
        [path insertObject:place(@(parent),@"arrow.turn.up.left") atIndex:0];parent=info[3];
    }
    [items addObjectsFromArray:path];
    for(NSString *name in @[@"Bookmarks",@"Recent"]){
        BOOL starred=[name isEqual:@"Bookmarks"];
        NSMutableArray *group=[NSMutableArray array];
        for(NSNumber *key in (starred?stars:recent)){
            if([seen containsObject:key] || (!starred && [stars containsObject:key]))continue;
            UIAction *a=place(key,starred?@"bookmark.fill":@"clock");
            if(!a)continue;
            if(group.count==5){
                if(starred)[group addObject:[UIAction actionWithTitle:@"All bookmarks…" image:[UIImage systemImageNamed:@"bookmark"] identifier:nil handler:^(UIAction *a){[owner find:@"" here:NO];}]];
                break;
            }
            if(starred && blood_ios_scope(bookHandle,key.unsignedIntValue,info,4)){
                BOOL mirror=snapshotMode&&blood_ios_mirror_source(bookHandle,key.unsignedIntValue);
                if(mirror || info[3])a.subtitle=[(mirror?@"Mirror in ":@"In ") stringByAppendingString:[self titleForKey:info[3]]?:@"Home"];
            }
            [group addObject:a];[seen addObject:key];
        }
        if(group.count)[items addObject:[UIMenu menuWithTitle:name image:nil identifier:nil options:UIMenuOptionsDisplayInline children:group]];
    }
    [items addObject:[UIAction actionWithTitle:@"Find a note" image:[UIImage systemImageNamed:@"magnifyingglass"] identifier:nil handler:^(UIAction *a){[owner find:@"" here:NO];}]];
    return items;
}
- (uint32_t)calendarKey:(NSDate *)date {
    NSCalendar *calendar=[[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    NSDateComponents *parts=[calendar components:NSCalendarUnitYear|NSCalendarUnitMonth|NSCalendarUnitDay fromDate:date];
    return (uint32_t)(parts.year*10000+parts.month*100+parts.day);
}
- (NSDate *)dateForDay:(uint32_t)day {
    NSDateComponents *parts=[NSDateComponents new];parts.year=day/10000;parts.month=day/100%100;parts.day=day%100;parts.hour=12;
    return [[[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian] dateFromComponents:parts];
}
- (NSString *)dayLabel:(uint32_t)day {
    NSDate *value=[self dateForDay:day];
    NSCalendar *cal=NSCalendar.currentCalendar;
    if([cal isDateInToday:value])return @"Today";
    if([cal isDateInYesterday:value])return @"Yesterday";
    if([cal isDateInTomorrow:value])return @"Tomorrow";
    NSDateFormatter *date=[NSDateFormatter new];
    [date setLocalizedDateFormatFromTemplate:day/10000==[self calendarKey:NSDate.date]/10000?@"EEEMMMd":@"yMMMd"];
    return [date stringFromDate:value];
}
- (void)calendarChanged:(NSNotification *)note {
    dispatch_async(dispatch_get_main_queue(),^{self->weekStrip.tag=0;[self updatePath];[self refresh];[self rebuildRows];});
}
- (void)calendarShortcut {
    if(field.markedTextRange || anchorKey || local.locked || labCopy || (disabledPlugins&DailyOff))return;
    [self openDate:NSDate.date];
    uint32_t today=[self calendarKey:NSDate.date];
    if(!rootKey || blood_ios_day_key(bookHandle,rootKey)!=today || [self pendingDayText] || local.unsaved)return;
    // Reuse a plain empty final child. Otherwise the trailing field stays
    // virtual so visiting Today cannot create empty bullets or clear Redo.
    uint32_t key=blood_ios_day_blank(bookHandle,rootKey);
    if(key){
        [self visitRow:key];[field becomeFirstResponder];[self revealCaret];
    }else if(!snapshotMode || appendAnchor)[self beginDayEntry:today focus:YES];
}
- (NSString *)fullDay:(uint32_t)day {
    return [NSDateFormatter localizedStringFromDate:[self dateForDay:day] dateStyle:NSDateFormatterFullStyle timeStyle:NSDateFormatterNoStyle];
}
- (BOOL)hasDayContent:(uint32_t)day {
    uint32_t key=blood_ios_day(bookHandle,day,0),range[4];
    return key && blood_ios_scope(bookHandle,key,range,4) && range[1]>range[0]+1;
}
- (CGFloat)layoutWeek:(uint32_t)day width:(CGFloat)width {
    if(stripDay!=day){stripDay=day;weekOffset=0;}
    if(day<10000000 || day>=100000000 || labCopy || (disabledPlugins&DailyOff) || [NSUserDefaults.standardUserDefaults boolForKey:@"HideWeekStrip"]){
        [weekStrip removeFromSuperview];weekStrip=nil;return 0;
    }
    if(weekStrip.tag==day && weekStrip.bounds.size.width==width)return weekStrip.bounds.size.height+6;
    [weekStrip removeFromSuperview];
    weekStrip=[[UIView alloc] initWithFrame:CGRectMake(0,0,width,104)];weekStrip.tag=day;
    weekStrip.backgroundColor=paper.backgroundColor;
    UIView *edge=[[UIView alloc] initWithFrame:CGRectMake(0,104,width,1/self.traitCollection.displayScale)];
    edge.backgroundColor=UIColor.separatorColor;edge.hidden=YES;[weekStrip addSubview:edge];
    [weekStrip addInteraction:[UILargeContentViewerInteraction new]];
    [paper addSubview:weekStrip];
    NSCalendar *cal=[[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    NSDate *date=[self dateForDay:day];
    NSInteger offset=([cal component:NSCalendarUnitWeekday fromDate:date]+6-blood_ios_week_start(bookHandle))%7;
    if(weekOffset){date=[cal dateByAddingUnit:NSCalendarUnitDay value:7*weekOffset+3-offset toDate:date options:0];offset=3;}
    NSDateFormatter *fmt=[NSDateFormatter new];[fmt setLocalizedDateFormatFromTemplate:@"MMMMy"];
    __weak Editor *owner=self;
    UIButton *month=[UIButton buttonWithType:UIButtonTypeSystem];
    month.frame=CGRectMake(12,0,width-(weekOffset?206:120),44);month.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
    UIButtonConfiguration *style=UIButtonConfiguration.plainButtonConfiguration;style.contentInsets=NSDirectionalEdgeInsetsMake(0,4,0,0);
    style.image=[UIImage systemImageNamed:@"chevron.down" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:11 weight:UIImageSymbolWeightSemibold]];
    style.imagePlacement=NSDirectionalRectEdgeTrailing;style.imagePadding=6;style.baseForegroundColor=UIColor.labelColor;
    style.attributedTitle=[[NSAttributedString alloc] initWithString:[fmt stringFromDate:date] attributes:@{NSFontAttributeName:[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:16 weight:UIFontWeightSemibold] maximumPointSize:20]}];
    month.configuration=style;month.accessibilityLabel=[@"Go to date, " stringByAppendingString:style.attributedTitle.string];
    month.showsLargeContentViewer=YES;month.largeContentTitle=month.accessibilityLabel;
    month.titleLabel.adjustsFontSizeToFitWidth=YES;
    [month addAction:[UIAction actionWithHandler:^(UIAction *a){[owner pickDate:[owner calendarKey:date] insert:nil];}] forControlEvents:UIControlEventTouchUpInside];[weekStrip addSubview:month];
    if(weekOffset){
        UIButton *reset=[UIButton buttonWithType:UIButtonTypeSystem];reset.frame=CGRectMake(width-190,0,90,44);
        NSDateFormatter *shortDate=[NSDateFormatter new];[shortDate setLocalizedDateFormatFromTemplate:@"MMMd"];
        [reset setTitle:[shortDate stringFromDate:[self dateForDay:day]] forState:UIControlStateNormal];
        [reset setImage:[UIImage systemImageNamed:@"arrow.uturn.backward" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:12]] forState:UIControlStateNormal];
        reset.titleLabel.adjustsFontSizeToFitWidth=YES;reset.accessibilityLabel=[@"Back to selected week, " stringByAppendingString:[self fullDay:day]];
        reset.showsLargeContentViewer=YES;reset.largeContentTitle=reset.accessibilityLabel;
        [reset addAction:[UIAction actionWithHandler:^(UIAction *a){[owner browseWeek:0];}] forControlEvents:UIControlEventTouchUpInside];[weekStrip addSubview:reset];
    }
    for(int i=0;i<2;i++){
        UIButton *arrow=[UIButton buttonWithType:UIButtonTypeSystem];arrow.frame=CGRectMake(width-100+i*44,0,44,44);
        arrow.accessibilityLabel=i?@"Next week":@"Previous week";arrow.tintColor=UIColor.secondaryLabelColor;
        arrow.showsLargeContentViewer=YES;arrow.largeContentTitle=arrow.accessibilityLabel;
        [arrow setImage:[UIImage systemImageNamed:i?@"chevron.right":@"chevron.left" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:17 weight:UIImageSymbolWeightMedium]] forState:UIControlStateNormal];
        uint32_t next=[self calendarKey:[cal dateByAddingUnit:NSCalendarUnitDay value:i?7:-7 toDate:date options:0]];
        arrow.enabled=next>=10000101 && next<=99991231;
        [arrow addAction:[UIAction actionWithHandler:^(UIAction *a){[owner browseWeek:i?1:-1];}] forControlEvents:UIControlEventTouchUpInside];
        [weekStrip addSubview:arrow];
    }
    CGFloat inset=MIN(12,MAX(0,(width-308)/2)),w=(width-2*inset)/7;
    [fmt setLocalizedDateFormatFromTemplate:@"EEEEE"];
    for(int i=0;i<7;i++){
        NSDate *d=[cal dateByAddingUnit:NSCalendarUnitDay value:i-offset toDate:date options:0];
        uint32_t key=[self calendarKey:d];BOOL selected=key==day,today=[cal isDateInToday:d];
        UIButton *cell=[UIButton buttonWithType:UIButtonTypeCustom];cell.frame=CGRectMake(inset+i*w,44,w,60);
        cell.accessibilityLabel=[self fullDay:key];
        cell.showsLargeContentViewer=YES;cell.largeContentTitle=cell.accessibilityLabel;
        if(selected)cell.accessibilityTraits|=UIAccessibilityTraitSelected;
        UIColor *ink=selected?UIColor.systemBackgroundColor:today?WarningInk():UIColor.labelColor;
        UIView *pill=[[UIView alloc] initWithFrame:CGRectMake((w-40)/2,0,40,58)];pill.layer.cornerRadius=16;pill.userInteractionEnabled=NO;
        if(selected)pill.backgroundColor=UIColor.labelColor;
        [cell addSubview:pill];
        for(int j=0;j<2;j++){
            UILabel *part=[[UILabel alloc] initWithFrame:CGRectMake(0,j?20:4,w,j?24:16)];part.textAlignment=NSTextAlignmentCenter;
            part.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:j?17:12 weight:today||selected?UIFontWeightSemibold:UIFontWeightRegular] maximumPointSize:j?20:14];
            part.adjustsFontSizeToFitWidth=YES;
            part.text=j?@(key%100).stringValue:[fmt stringFromDate:d];part.textColor=j?ink:[ink colorWithAlphaComponent:.74];[cell addSubview:part];
        }
        if([self hasDayContent:key]){
            UIView *dot=[[UIView alloc] initWithFrame:CGRectMake(w/2-2,47,4,4)];dot.backgroundColor=ink;dot.layer.cornerRadius=2;dot.userInteractionEnabled=NO;
            [cell addSubview:dot];cell.accessibilityValue=@"Has notes";
        }
        [cell addAction:[UIAction actionWithHandler:^(UIAction *a){[owner openDate:d];}] forControlEvents:UIControlEventTouchUpInside];[weekStrip addSubview:cell];
    }
    return weekStrip.bounds.size.height+6;
}
- (void)browseWeek:(NSInteger)step {
    weekOffset=step?weekOffset+step:0;weekStrip.tag=0;
    [self rebuildRows];
}
- (BOOL)pendingDayText {
    return !activeRow && (emptyDay || rootKey) && [field.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length;
}
- (void)beginDayEntry:(uint32_t)day focus:(BOOL)focus {
    [self clearReceipt];blood_ios_break_run(bookHandle);
    if(!focus)[field resignFirstResponder];
    emptyDay=rootKey?0:day;activeRow=activeMirror=0;mirrorPath=nil;
    switching=YES;field.editable=YES;storedText=field.text=@"";beforeText=field.selectedRange=NSMakeRange(0,0);switching=NO;
    if(!rootKey)paper.contentOffset=CGPointZero;
    [self indexRows];[self refresh];[self rebuildRows];
    if(focus){[field becomeFirstResponder];[self revealCaret];}
}
- (void)startOnToday {
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    if(!local || !bookHandle || local.locked || local.unsaved || labCopy || self.requestedFile ||
       (disabledPlugins&DailyOff) || ![prefs boolForKey:@"StartOnToday"] || focusState[0] || receipt ||
       [prefs objectForKey:[local.name stringByAppendingString:@".draft"]])return;
    // A launch is a reading action. Don't focus the keyboard or write a
    // calendar branch merely because the person opened the app.
    uint32_t day=[self calendarKey:NSDate.date], key=blood_ios_day(bookHandle,day,0);
    if(key)[self openBranch:key query:nil here:NO];
    else {
        [self rememberPage:nil here:NO result:0 source:0 places:0];
        [self beginDayEntry:day focus:NO];
    }
}
- (void)openDate:(NSDate *)date {
    if(labCopy || (disabledPlugins&DailyOff) || field.markedTextRange || anchorKey || local.locked)return;
    [self storeRow];
    uint32_t day=[self calendarKey:date];
    uint32_t key=blood_ios_day(bookHandle,day,0);
    if([self pendingDayText])return;
    if(weekOffset)[self browseWeek:0];
    if(key){[self openBranch:key query:nil here:NO];return;}
    if(day==emptyDay){[field becomeFirstResponder];return;}
    // A blank day is a route, not an inserted node or a Quick add draft.
    [self rememberPage:nil here:NO result:0 source:0 places:0];
    rootKey=0;redoDay=0;outlineQuery=nil;
    [self beginDayEntry:day focus:[NSCalendar.currentCalendar isDateInToday:date]];
    UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,field);
}
- (UICalendarViewDecoration *)calendarView:(UICalendarView *)view decorationForDateComponents:(NSDateComponents *)parts {
    return [self hasDayContent:(uint32_t)(parts.year*10000+parts.month*100+parts.day)]?[UICalendarViewDecoration decorationWithColor:UIColor.systemBlueColor size:UICalendarViewDecorationSizeSmall]:nil;
}
- (void)dateSelection:(UICalendarSelectionSingleDate *)selection didSelectDate:(NSDateComponents *)parts {
    if(!parts){[self dismissViewControllerAnimated:YES completion:^{[self confirmWeek];}];return;}
    NSDate *date=[self dateForDay:(uint32_t)(parts.year*10000+parts.month*100+parts.day)];
    void (^choose)(NSDate *)=((DaySelection *)selection).choose;
    [self dismissViewControllerAnimated:YES completion:^{choose(date);[self confirmWeek];}];
}
- (void)pickDate {
    [self pickDate:emptyDay?:blood_ios_day_key(bookHandle,rootKey) insert:nil];
}
- (void)pickDate:(uint32_t)key insert:(void (^)(NSDate *))insert {
    if(field.markedTextRange || local.locked || self.presentedViewController)return;
    [field resignFirstResponder];
    UIViewController *page=[UIViewController new];page.title=insert?@"Insert date":@"Daily notes";
    page.view.backgroundColor=UIColor.systemBackgroundColor;
    UICalendarView *picker=[UICalendarView new];
    NSCalendar *calendar=[[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    calendar.firstWeekday=blood_ios_week_start(bookHandle)==0?1:2;picker.calendar=calendar;
    picker.maximumContentSizeCategory=UIContentSizeCategoryExtraLarge;
    picker.delegate=self;
    __weak Editor *owner=self;
    DaySelection *selection=[[DaySelection alloc] initWithDelegate:self];
    selection.choose=insert?:^(NSDate *date){[owner openDate:date];};
    picker.selectionBehavior=selection;
    if(key>=10000000 && key<100000000){
        NSDateComponents *parts=[NSDateComponents new];parts.year=key/10000;parts.month=key/100%100;parts.day=key%100;parts.hour=12;
        picker.visibleDateComponents=parts;
        if(!insert)[selection setSelectedDate:parts animated:NO];
    }
    UIScrollView *scroll=[UIScrollView new];scroll.translatesAutoresizingMaskIntoConstraints=NO;
    [page.view addSubview:scroll];
    UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[picker]];
    stack.axis=UILayoutConstraintAxisVertical;stack.spacing=10;stack.translatesAutoresizingMaskIntoConstraints=NO;
    [scroll addSubview:stack];
    UISegmentedControl *days=insert?nil:[self weekChoice:picker];
    if(days){
        UILabel *label=[UILabel new],*help=[UILabel new];
        label.text=@"Week starts on";label.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
        help.text=WeekHelp;help.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];help.textColor=DetailInk();
        label.maximumContentSizeCategory=help.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;
        label.numberOfLines=help.numberOfLines=0;label.adjustsFontForContentSizeCategory=help.adjustsFontForContentSizeCategory=YES;
        [stack addArrangedSubview:label];[stack addArrangedSubview:days];[stack addArrangedSubview:help];
    }
    UILayoutGuide *safe=page.view.safeAreaLayoutGuide;
    UILayoutGuide *content=scroll.contentLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [scroll.topAnchor constraintEqualToAnchor:safe.topAnchor],[scroll.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor],
        [scroll.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],[scroll.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor],
        [stack.topAnchor constraintEqualToAnchor:content.topAnchor constant:8],[stack.bottomAnchor constraintEqualToAnchor:content.bottomAnchor constant:-12],
        [stack.leadingAnchor constraintEqualToAnchor:content.leadingAnchor constant:20],[stack.trailingAnchor constraintEqualToAnchor:content.trailingAnchor constant:-20],
        [stack.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor constant:-40]]];
    page.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner dismissViewControllerAnimated:YES completion:^{Editor *e=owner;if(e && insert)[e->field becomeFirstResponder];[e confirmWeek];}];}]];
    page.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithPrimaryAction:[UIAction actionWithTitle:@"Today" image:nil identifier:nil handler:^(UIAction *a){
        [owner dismissViewControllerAnimated:YES completion:^{selection.choose(NSDate.date);[owner confirmWeek];}];
    }]];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:page];
    CGFloat height=days?690:552;
    nav.sheetPresentationController.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"month" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> c){return MIN(c.maximumDetentValue,height);} ],UISheetPresentationControllerDetent.largeDetent];
    if(UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))nav.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    nav.presentationController.delegate=self;
    if(insert)insertionCalendar=nav.presentationController;
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)openBranch:(uint32_t)key query:(NSString *)query here:(BOOL)here {
    [self openBranch:key query:query here:here source:0 places:0 backlinks:NO];
}
- (void)rememberPage:(NSString *)query here:(BOOL)here result:(uint32_t)result source:(uint32_t)source places:(uint32_t)places {
    // A blank day has no node, so its frame carries the date instead.
    [trail addObject:@{@"root":@(rootKey),@"day":@(emptyDay),@"row":@(activeRow),@"mirror":@(activeMirror),@"path":mirrorPath?:NSData.data,@"range":[NSValue valueWithRange:field.selectedRange],@"offset":@(paper.contentOffset.y),@"query":query?:@"",@"filter":outlineQuery?:@"",@"here":@(here),@"result":@(result),@"source":@(source),@"places":@(places)}];
    if(trail.count>64)[trail removeObjectAtIndex:0];
}
- (void)openBranch:(uint32_t)key query:(NSString *)query here:(BOOL)here source:(uint32_t)source places:(uint32_t)places backlinks:(BOOL)backlinks {
    if(snapshotMode)key=blood_ios_mirror_source(bookHandle,key)?:key;
    uint32_t target[4];
    if(field.markedTextRange || anchorKey || local.locked || !blood_ios_scope(bookHandle,key,target,4))return;
    if(!emptyDay && key==rootKey && !query.length && !source)return;
    BOOL samePage=key==rootKey;
    if(snapshotMode && receipt)[self clearReceipt];
    [self storeRow];blood_ios_break_run(bookHandle);
    if([self pendingDayText])return;
    [self rememberPage:query here:here result:source?:key source:backlinks||places?source:0 places:places];
    outlineQuery=nil;
    emptyDay=0;
    activeMirror=0;mirrorPath=nil;
    [field resignFirstResponder];
    if(key){
        [recent removeObject:@(key)];[recent insertObject:@(key) atIndex:0];
        if(recent.count>12)[recent removeLastObject];
        if(local)[NSUserDefaults.standardUserDefaults setObject:recent forKey:[local.name stringByAppendingString:@".visits"]];
    }
    rootKey=key;
    returningRow=0;
    if(hideCompleted && source){
        // A global Find result may live in a hidden branch. Open the
        // matching page itself instead of highlighting an unrelated row.
        [self indexRowsKeeping:0];
        if(![visibleKeys containsObject:@(source)])rootKey=source;
    }
    paper.contentOffset=CGPointZero;
    [self loadRow:source?:key?:((const uint32_t *)rowIndex.bytes)[0] selection:NSMakeRange(0,0)];
    if(source){[self showActiveRow];[self highlightRow];}
    if(!samePage)[self animatePage:1];
}
- (void)highlightRow {
    [self highlightFrame:field.frame];
}
- (void)highlightFrame:(CGRect)frame {
    [rowFlash removeFromSuperview];
    if(UIAccessibilityIsReduceMotionEnabled())return;
    UIView *flash=[[UIView alloc] initWithFrame:CGRectMake(8,frame.origin.y,MAX(0,paper.bounds.size.width-16),frame.size.height)];
    rowFlash=flash;
    flash.userInteractionEnabled=NO;flash.layer.cornerRadius=9;flash.backgroundColor=UIColor.quaternarySystemFillColor;
    [paper insertSubview:flash atIndex:0];
    [UIView animateWithDuration:.9 delay:0 options:UIViewAnimationOptionAllowUserInteraction|UIViewAnimationOptionCurveEaseOut animations:^{flash.alpha=0;} completion:^(BOOL done){[flash removeFromSuperview];}];
}
- (void)animatePage:(CGFloat)direction {
    if(!UIAccessibilityIsReduceMotionEnabled()){
        paper.transform=CGAffineTransformMakeTranslation(22*direction,0);paper.alpha=.72;
        [UIView animateWithDuration:.2 delay:0 options:UIViewAnimationOptionCurveEaseOut|UIViewAnimationOptionBeginFromCurrentState|UIViewAnimationOptionAllowUserInteraction animations:^{self->paper.transform=CGAffineTransformIdentity; self->paper.alpha=1;} completion:nil];
    }
    UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,field);
}
- (void)goBack {
    if(!trail.count || field.markedTextRange || anchorKey)return;
    [self storeRow]; [field resignFirstResponder];blood_ios_break_run(bookHandle);
    if([self pendingDayText])return;
    uint32_t leaving=rootKey;
    emptyDay=0;
    NSDictionary *frame; uint32_t target[4],day;
    BOOL daily=!labCopy && !(disabledPlugins&DailyOff);
    do {
        frame=trail.lastObject;[trail removeLastObject]; rootKey=[frame[@"root"] unsignedIntValue];
        day=[frame[@"day"] unsignedIntValue];
    }while(trail.count && (day?!daily:!blood_ios_scope(bookHandle,rootKey,target,4)));
    if(day && daily){
        // The day may have gained its first bullet since the visit. Return
        // to that branch, or to the same blank route without writing it.
        rootKey=blood_ios_day(bookHandle,day,0);
        if(!rootKey){
            outlineQuery=nil;
            [self beginDayEntry:day focus:NO];[self animatePage:-1];
            return;
        }
    }
    outlineQuery=[frame[@"filter"] length]?frame[@"filter"]:nil;
    NSNumber *row=frame[@"row"];
    returningRow=hideCompleted && leaving!=rootKey && leaving==row.unsignedIntValue?leaving:0;
    activeMirror=[frame[@"mirror"] unsignedIntValue];mirrorPath=frame[@"path"];
    [self indexRowsKeeping:0];
    BOOL valid=[visibleKeys containsObject:row] || (activeMirror && [visibleKeys containsObject:@(activeMirror)] && expandedMirrors[@(activeMirror)] && blood_ios_mirror_slot(bookHandle,activeMirror,mirrorPath.bytes,mirrorPath.length/4,0,256));
    [self loadRow:valid?row.unsignedIntValue:visibleKeys.firstObject.unsignedIntValue selection:valid?[frame[@"range"] rangeValue]:NSMakeRange(0,0)];
    paper.contentOffset=CGPointMake(0,MIN([frame[@"offset"] doubleValue],MAX(0,paper.contentSize.height-paper.bounds.size.height)));
    [self rebuildRows]; [self animatePage:-1];
    if([frame[@"query"] length])[self find:frame[@"query"] here:[frame[@"here"] boolValue] source:[frame[@"result"] unsignedIntValue]];
    if([frame[@"places"] unsignedIntValue])[self showPlaces:[frame[@"places"] unsignedIntValue]];
    else if([frame[@"source"] unsignedIntValue])[self find:nil here:NO source:[frame[@"source"] unsignedIntValue]];
}
- (BOOL)gestureRecognizerShouldBegin:(UIGestureRecognizer *)gesture {
    if(gesture==rowSwipe){
        CGPoint p=[rowSwipe locationInView:self.view];
        return swipeTarget.superview==paper && NSProcessInfo.processInfo.systemUptime-swipeStart<.35 && fabs(p.x-swipeOrigin.x)>1.2*fabs(p.y-swipeOrigin.y);
    }
    if(gesture!=backGesture)return YES;
    CGPoint v=[backGesture velocityInView:self.view];return v.x>fabs(v.y);
}
- (void)swipeBranch:(UIPanGestureRecognizer *)g {
    UIView *target=swipeTarget;
    if(g.state==UIGestureRecognizerStateBegan){
        CGRect viewport=UIEdgeInsetsInsetRect(paper.bounds,UIEdgeInsetsMake([self pinnedWeekHeight],0,0,0));
        CGRect row=CGRectIntersection(viewport,CGRectMake(0,target.frame.origin.y,paper.bounds.size.width,target.frame.size.height));
        if(CGRectIsEmpty(row))return;
        swipeImage=[paper resizableSnapshotViewFromRect:row afterScreenUpdates:NO withCapInsets:UIEdgeInsetsZero];
        swipeSlot=[[UIView alloc] initWithFrame:row];
        swipeSlot.userInteractionEnabled=NO;swipeSlot.clipsToBounds=YES;
        swipeSlot.backgroundColor=PageColor();
        swipeImage.frame=swipeSlot.bounds;
        [swipeSlot addSubview:swipeImage];
        UIView *tint=[[UIView alloc] initWithFrame:CGRectInset(swipeSlot.bounds,6,0)];
        tint.layer.cornerRadius=10;tint.backgroundColor=AccentInk();tint.alpha=0;
        [swipeSlot addSubview:tint];[paper addSubview:swipeSlot];
    }
    if(!swipeSlot)return;
    CGFloat x=[g locationInView:self.view].x-swipeOrigin.x;
    BOOL armed=fabs(x)>=56 && target.superview==paper && selectedBranches==swipeSelection && (target!=field || activeRow==swipeKey);
    if(g.state==UIGestureRecognizerStateChanged || g.state==UIGestureRecognizerStateBegan){
        if(armed!=swipeArmed){swipeArmed=armed;[[UISelectionFeedbackGenerator new] selectionChanged];}
        x=copysign(MAX(0,fabs(x)-10),x);
        CGFloat travel=x<0?MAX(x,-14)-MAX(0,-x-14)*.08:MIN(x,32)+MAX(0,x-32)*.15;
        if(!UIAccessibilityIsReduceMotionEnabled())swipeImage.transform=CGAffineTransformMakeTranslation(travel,0);
        BOOL removing=target.accessibilityTraits&UIAccessibilityTraitSelected;
        swipeImage.alpha=armed && removing?.55:1;
        swipeSlot.subviews.lastObject.alpha=armed && !removing?.14:0;
        return;
    }
    UIView *slot=swipeSlot,*image=swipeImage;
    swipeSlot=nil;swipeImage=nil;
    if(armed && g.state==UIGestureRecognizerStateEnded && [self canSelectBranches]){
        [slot removeFromSuperview];[self toggleBranch:swipeKey];return;
    }
    [UIView animateWithDuration:UIAccessibilityIsReduceMotionEnabled()?0:.18 animations:^{
        image.transform=CGAffineTransformIdentity;slot.alpha=0;
    } completion:^(BOOL finished){[slot removeFromSuperview];}];
}
- (void)swipeBack:(UIPanGestureRecognizer *)g {
    if(anchorKey || field.markedTextRange)return;
    CGFloat x=MAX(0,[g translationInView:self.view].x);
    if(g.state==UIGestureRecognizerStateChanged){
        if(!UIAccessibilityIsReduceMotionEnabled())paper.transform=CGAffineTransformMakeTranslation(x,0);return;
    }
    if(g.state==UIGestureRecognizerStateEnded && (x>self.view.bounds.size.width*.32 || (x>24 && [g velocityInView:self.view].x>600))){
        if(UIAccessibilityIsReduceMotionEnabled()){[self goBack];return;}
        UIView *leaving=[paper snapshotViewAfterScreenUpdates:NO];leaving.frame=paper.frame;
        [paper.superview insertSubview:leaving aboveSubview:paper];
        paper.transform=CGAffineTransformIdentity;[self goBack];
        [UIView animateWithDuration:.18 delay:0 options:UIViewAnimationOptionCurveEaseOut animations:^{leaving.transform=CGAffineTransformMakeTranslation(self.view.bounds.size.width,0);} completion:^(BOOL complete){[leaving removeFromSuperview];}];
    }else if(g.state!=UIGestureRecognizerStateBegan){
        [UIView animateWithDuration:.15 animations:^{self->paper.transform=CGAffineTransformIdentity;}];
    }
}
- (void)toggleRow:(uint32_t)key operation:(uint32_t)op {
    if(field.markedTextRange||local.locked||(labCopy && op!=3))return;
    [self storeRow];
    if(op==3 && ![self canComplete:key]){
        if([self pendingMove])[self showReceipt:@"Sync the move first · Review" key:nil action:ReviewSync];
        return;
    }
    uint32_t pos[4]={0};uint16_t blank=0;
    if(key==activeRow){pos[0]=field.selectedRange.location;pos[1]=NSMaxRange(field.selectedRange);}
    if(!blood_ios_edit(bookHandle,key,op,&blank,0,pos,4))return;
#if TARGET_OS_SIMULATOR
    if(labCopy){LabRecord(local,bookHandle,0,nil);[self updatePendingEdits];}
#endif
    NSData *before=projection;
    if(op==3 && returningRow==key)returningRow=0;
    [self saveOutline];[self indexRows];
    if(op==3)[self finishFocusIfCompleted:&key count:1];
    if(op==3 && projection)[self restoreVisibleEditor:before];
    else if(activeMirror && op==2)[self loadRow:[visibleKeys containsObject:@(activeMirror)]?activeMirror:key selection:NSMakeRange(0,0)];
    else if([visibleKeys containsObject:@(activeMirror?:activeRow)])[self rebuildRows];
    else [self loadRow:key selection:NSMakeRange(0,0)];
}
- (void)finishFocusIfCompleted:(const uint32_t *)keys count:(NSUInteger)count {
    if(!snapshotMode || !focusState[0] || focusState[0]==4 || ![self focusSourceMatches:focusState[7]])return;
    uint32_t range[4];
    for(NSUInteger i=0;i<count;i++){
        if((blood_ios_mirror_source(bookHandle,keys[i])?:keys[i])!=focusState[7])continue;
        if(blood_ios_scope(bookHandle,keys[i],range,4) && ((const uint32_t *)completedRows.bytes)[range[0]])[self tick:4];
        return;
    }
}
- (void)addHere {
    if(field.markedTextRange||local.locked)return;
    [self storeRow];
    uint32_t key=blood_ios_append(bookHandle,rootKey);if(!key)return;
    [self saveOutline];[self loadRow:key selection:NSMakeRange(0,0)];[self showActiveRow];[self revealCaret];
}
- (void)showFilter:(NSString *)query scoped:(BOOL)scoped first:(uint32_t)first {
    if(field.markedTextRange || !query.length || anchorKey)return;
    if(!outlineQuery)[self rememberPage:nil here:NO result:0 source:0 places:0];
    [self clearReceipt];
    outlineQuery=query;
    if(!scoped)rootKey=0;
    returningRow=activeMirror=0;mirrorPath=nil;
    paper.contentOffset=CGPointZero;
    [self loadRow:first selection:NSMakeRange(0,0)];
    if(matchCount){[self showActiveRow];[self highlightRow];}
    UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,queryButton);
}
- (void)openFind { [self find:outlineQuery?:@"" here:outlineQuery && rootKey]; }
- (void)openBacklinks { [self find:nil here:NO]; }
- (OutlineFind *)finder {
    OutlineFind *picker=[[OutlineFind alloc] initWithStyle:UITableViewStyleInsetGrouped];
    picker.book=bookHandle; picker.root=rootKey; picker.stars=stars; picker.recent=recent; picker.masked=scribble;
    picker.hideToday=labCopy||(disabledPlugins&DailyOff)!=0;
    return picker;
}
- (void)find:(NSString *)query here:(BOOL)here {
    [self find:query here:here source:0];
}
- (void)showPlaces:(uint32_t)key {
    if(field.markedTextRange || self.presentedViewController || local.locked)return;
    [self storeRow];[field resignFirstResponder];
    OutlineFind *picker=[self finder];picker.occurrence=key;
    __weak Editor *owner=self;
    picker.open=^(uint64_t place,NSString *q,BOOL scoped){
        Editor *e=owner;uint32_t info[4];
        if(e && blood_ios_scope(e->bookHandle,(uint32_t)place,info,4))
            [e openBranch:info[3] query:nil here:NO source:(uint32_t)place places:key backlinks:NO];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:picker];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    CGFloat height=169+MIN(5,blood_ios_occurrences(bookHandle,key))*MAX(73,3.5*[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight);
    nav.sheetPresentationController.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"places" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(height,ctx.maximumDetentValue);}],UISheetPresentationControllerDetent.largeDetent];
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)find:(NSString *)query here:(BOOL)here source:(uint32_t)source {
    if(field.markedTextRange || self.presentedViewController || local.locked)return;
    // Capture the occurrence before Find takes the keyboard. A stale Home
    // selection or the enclosing mirror is never an implicit action target.
    BOOL editing=field.isFirstResponder;
    uint32_t page=rootKey, target=editing?(activeMirror?0:activeRow):page;
    [self storeRow]; [field resignFirstResponder];
    OutlineFind *picker=[self finder];picker.query=scribble?@"":query;picker.here=here;
    picker.backlinks=query==nil;
    picker.returnSource=source;
    if(picker.backlinks && !backlinkCount)return;
    __weak Editor *owner=self;
    if(query && snapshotMode && local && !labCopy && !scribble && !emptyDay && !anchorKey && !local.unsaved && ![self pendingDayText]){
        sqlite3_int64 revision=local.revision;
        uint32_t available=(1<<1)|(1<<(hideCompleted?5:6))|(1<<(spotlight?8:7))|(1<<9)|(1<<15);
        available|=(1<<19)|(1<<20)|(1<<22)|(([self availableHistory]&3)<<23);
        if(page)available|=1<<21;
        if(!picker.hideToday)available|=1<<2;
        if(!outlineQuery)available|=(1<<3)|(1<<4);
        picker.actionPage=page?QuickAddPreview([self titleForKey:page],44):@"Entire outline";
        if(target){
            NSString *name=QuickAddPreview([self titleForKey:target],44);
            picker.actionTarget=name.length?name:@"Untitled";
            available|=1<<([stars containsObject:@(target)]?17:16);
            if(!(disabledPlugins&FocusOff) && !focusState[0])available|=1<<18;
            uint32_t lock=blood_ios_lock_action(bookHandle,target);
            if(lock)available|=1<<(lock==1?10:11);
            if(target!=page)available|=1<<12;
            if(!outlineQuery){
                available|=1<<14;
                available|=[self todayActions:target];
                if([self neighborFor:target down:NO])available|=1u<<25;
                if([self neighborFor:target down:YES])available|=1u<<26;
                if(target!=page && [self canPickMove:target])available|=1<<13;
            }
        }
        picker.availableActions=available;
        picker.runAction=^(uint32_t command){
            Editor *e=owner;if(!e || e->local.locked || e->field.markedTextRange || e.presentedViewController)return;
            if(e->rootKey!=page || e->local.revision!=revision || e->local.unsaved ||
               ((blood_ios_target_actions()&(1u<<command)) && editing && (e->activeRow!=target || e->activeMirror))){
                [e showReceipt:@"Outline changed. Open Find again." key:nil];return;
            }
            switch(command){
                case 1:[e capture];break;
                case 2:[e calendarShortcut];break;
                case 3:case 4:[e foldPage:page collapsed:command==3];break;
                case 5:case 6:if(e->hideCompleted==(command==5))[e toggleCompletedVisibility];break;
                case 7:case 8:
                    [e setSpotlight:command==7];
                    if(editing && e->field.editable && e->activeRow==target)[e->field becomeFirstResponder];
                    break;
                case 9:[e copyMarkdown];break;
                case 10:case 11:[e confirmLock:target protect:command==10];break;
                case 12:[e openBranch:target query:nil here:NO];break;
                case 13:[e pickDestinationForMirror:0];break;
                case 14:[e pickDestinationForMirror:target];break;
                case 15:[e chooseAppearance];break;
                case 16:case 17:
                    if([e->stars containsObject:@(target)]==(command==17))[e->moreButton sendAction:[e starAction:target]];
                    break;
                case 18:if(!(e->disabledPlugins&FocusOff) && !e->focusState[0])[e focusOn:target];break;
                case 19:[e reviewTrash];break;
                case 20:[e pluginSettings];break;
                case 21:[e presentDeck:page];break;
                case 22:[e openRecovery];break;
                case 23:case 24:
                    if([e availableHistory]&(1u<<(command-23))){[e clearReceipt];[e change:command-14];[e showActiveRow];}
                    break;
                case 27:case 28:[e sendToToday:target mirror:command==28];break;
                case 25:case 26:{
                    BOOL down=command==26;
                    uint32_t other=[e neighborFor:target down:down];
                    if(other && editing){
                        [e swapBullet:target with:other down:down];
                        if(e->activeRow==target && e->field.editable)[e->field becomeFirstResponder];
                    }
                    break;
                }
            }
        };
    }
    if(query && !scribble && snapshotMode && !emptyDay && !anchorKey && savedFilters){
        picker.saved=savedFilters;
        picker.savedChanged=^{[owner updatePath];};
    }
    if(snapshotMode && query && !emptyDay && !anchorKey)picker.showOutline=^(uint32_t first,NSString *q,BOOL scoped){
        [owner showFilter:q scoped:scoped first:first];
    };
    picker.open=^(uint64_t key,NSString *q,BOOL scoped){
        Editor *e=owner;uint32_t info[4];
        // Landing on the parent keeps a mirror result at its actual location.
        if(!e)return;
        if(query && (!q.length || !e->snapshotMode || key==e->rootKey))[e openBranch:(uint32_t)key query:q here:scoped];
        else if(blood_ios_scope(e->bookHandle,(uint32_t)key,info,4))[e openBranch:info[3] query:q here:scoped source:(uint32_t)key places:0 backlinks:query==nil];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:picker];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    if(picker.backlinks){
        CGFloat height=MIN(440,128+MIN(5,backlinkCount)*MAX(74,[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight*3.5));
        nav.sheetPresentationController.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"sources" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> c){return MIN(height,c.maximumDetentValue);}],UISheetPresentationControllerDetent.largeDetent];
    }
    [self presentViewController:nav animated:YES completion:nil];
}
// Quick add and Today share the Daily/year/month/week/day/entry identity batch.
- (NSData *)newOutlineIDs:(BOOL)dated {
    NSMutableData *ids=[NSMutableData data];
    for(int i=0;i<(dated?6:1);i++)[ids appendData:[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSASCIIStringEncoding]];
    return ids;
}
- (uint32_t)todayActions:(uint32_t)key {
    if(!key || !snapshotMode || !local || labCopy || local.locked || local.unsaved || outlineQuery || anchorKey || emptyDay || scribble || (disabledPlugins&DailyOff))return 0;
    uint32_t choices=blood_ios_today_actions(bookHandle,key,[self calendarKey:NSDate.date]);
    return key==rootKey?choices&~(1u<<27):choices;
}
- (BOOL)canSelectBranches {
    return snapshotMode && local && !labCopy && !local.locked && !local.unsaved && !outlineQuery && !emptyDay && !scribble &&
        ![self pendingDayText] && ![NSUserDefaults.standardUserDefaults objectForKey:[local.name stringByAppendingString:@".draft"]];
}
- (void)toggleBranch:(uint32_t)key {
    if(!key || key==rootKey || field.markedTextRange || self.presentedViewController || ![visibleKeys containsObject:@(key)])return;
    if(!selectedBranches){
        [field resignFirstResponder];[self storeRow];
        if(![self canSelectBranches])return;
    }
    uint32_t keys[201],roots[200],count=0;
    const uint32_t *old=selectedBranches.bytes;
    for(NSUInteger i=0;i<selectedBranches.length/4;i++)if(old[i]!=key)keys[count++]=old[i];
    if(count==selectedBranches.length/4)keys[count++]=key;
    if(!count){[self endSelection];return;}
    if(count>200){[self showReceipt:@"Select up to 200 bullets" key:nil];return;}
    count=blood_ios_selected_roots(bookHandle,keys,count,roots,200);
    if(!count || count>200)return;
    BOOL reverse=key==roots[0];
    [self applyRoots:roots count:count anchor:roots[reverse?count-1:0] focus:roots[reverse?0:count-1] reveal:key];
}
- (void)rangeKey:(UIKeyCommand *)command {
    [self selectRangeAction:[command.input isEqual:UIKeyInputUpArrow]?1:[command.input isEqual:UIKeyInputDownArrow]?2:3];
}
- (void)selectRangeAction:(uint32_t)action {
    if(!selectedBranches || ![self canSelectBranches] || self.presentedViewController || field.markedTextRange)return;
    uint32_t range[202],count=0;
    NSString *reason=nil;
    if(action!=3 && selectedBranches.length>4){
        // Independent taps may leave gaps. An arrow must never check the skipped rows.
        count=blood_ios_select_range(bookHandle,anchorKey,edgeKey,5,rootKey,hideCompleted,range,202);
        if(count!=selectedBranches.length/4 || memcmp(range+2,selectedBranches.bytes,selectedBranches.length)){
            reason=@"Shift+↑ or ↓ needs adjacent bullets in one list.";
            if(count==selectedBranches.length/4+1){
                const uint32_t *roots=selectedBranches.bytes;
                for(uint32_t i=0;i<count-1;i++)if(range[i+2]!=roots[i]){
                    NSString *title=[self titleForKey:range[i+2]];
                    if(title.length && ![title containsString:@"||"])reason=[NSString stringWithFormat:@"Select “%@” to extend this range.",QuickAddPreview(title,22)];
                    break;
                }
            }
        }
    }
    if(!reason){
        count=blood_ios_select_range(bookHandle,anchorKey,edgeKey,action,rootKey,hideCompleted,range,202);
        if(count>200)reason=@"Select up to 200 bullets. Open a smaller page to select all.";
        else if(!count)reason=@"No visible bullets to select here.";
    }
    if(reason){
        selectionReason.text=reason;selectionReason.hidden=NO;selectionReason.textColor=WarningInk();
        [self.view layoutIfNeeded];[self revealSelectedRows];
        [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeWarning];
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,reason);return;
    }
    if(count==selectedBranches.length/4 && !memcmp(range+2,selectedBranches.bytes,selectedBranches.length))return;
    [self applyRoots:range+2 count:count anchor:range[0] focus:range[1] reveal:action==3?range[0]:range[1]];
}
- (void)applyRoots:(const uint32_t *)roots count:(uint32_t)count anchor:(uint32_t)anchor focus:(uint32_t)focus reveal:(uint32_t)key {
    selectedBranches=[NSData dataWithBytes:roots length:count*4];
    selectionMoves=selectionRedos=0;
    anchorKey=anchor;edgeKey=focus;
    field.userInteractionEnabled=NO;field.accessibilityElementsHidden=YES;
    pageTools.hidden=YES;selectionTools.hidden=NO;timerButton.enabled=NO;
    [self clearReceipt];[self becomeFirstResponder];
    NSString *reason=[self updateSelectionActions];
    [self resetSelectionCopy];
    selectionTarget=key;
    [self rebuildRows];[UIMenuSystem.mainSystem setNeedsRebuild];
    // The dock takes space from the list. Keep the last tap above it, even
    // when a lock explanation appears or the keyboard has just closed.
    [self.view layoutIfNeeded];
    for(UIView *line in lines)if(line.tag==key && [line.accessibilityIdentifier isEqual:@"outline-selection"]){
        CGRect rect=CGRectInset(line.frame,0,-12);
        CGFloat inset=[self pinnedWeekHeight];
        rect.origin.y-=inset;rect.size.height=MIN(paper.bounds.size.height,rect.size.height+inset);
        [paper scrollRectToVisible:rect animated:NO];
        break;
    }
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,reason.length?[NSString stringWithFormat:@"%@. %@",selectionCount.text,reason]:selectionCount.text);
}
- (void)setArranging:(BOOL)arranging {
    arrangeButtons.hidden=!arranging;selectionButtons.hidden=arranging;
    [self updateSelectionActions];[self.view layoutIfNeeded];[self revealSelectedRows];
    UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,arranging?arrangeButtons.arrangedSubviews.firstObject:selectionMove);
}
- (NSString *)crossingTitle:(uint32_t)action {
    uint32_t target=blood_ios_step_parent(bookHandle,selectedBranches.bytes,selectedBranches.length/4,action,hideCompleted,rootKey);
    if(!target)return nil;
    NSString *title=QuickAddPreview([self titleForKey:target],24);
    return title.length?title:@"Untitled";
}
- (NSString *)updateSelectionActions {
    const uint32_t *roots=selectedBranches.bytes;
    uint32_t count=(uint32_t)selectedBranches.length/4;
    uint32_t total=blood_ios_selected_total(bookHandle,roots,count);
    NSString *label=total>count?[NSString stringWithFormat:@"%u %@ · %u bullets",count,count==1?@"branch":@"branches",total]:[NSString stringWithFormat:@"%u selected",count];
    BOOL compact=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    BOOL stacked=compact && total>count;
    selectionCount.numberOfLines=stacked?2:1;
    selectionCount.maximumContentSizeCategory=stacked?UIContentSizeCategoryExtraExtraExtraLarge:nil;
    selectionCount.text=stacked?[NSString stringWithFormat:@"%u selected\n%u bullets total",count,total]:label;
    selectionCount.accessibilityLabel=label;
    selectionCount.accessibilityHint=nil;
    selectionUndo.hidden=selectionRedo.hidden=!(selectionMoves || selectionRedos);
    selectionUndo.enabled=selectionMoves && ([self availableHistory]&1);
    selectionRedo.enabled=selectionRedos && ([self availableHistory]&2);
    if(!arrangeButtons.hidden){
        NSArray *reasons=@[@"",@"Choose the bullets again.",@"Choose bullets with the same parent.",@"Select the bullets in between, too.",@"Show the hidden bullets first.",@"Open the parent page first.",@"The parent is locked.",@"Calendar groups stay in place.",@"At the edge of this list.",@"Zoom out to move beyond this page.",@"The destination is locked.",@"The destination is a mirror.",@"Show completed to see the destination.",@"A mirror can’t change levels here.",@"This would create a loop.",@"Not enough space to save this move."];
        NSArray *edges=@[@"No list above.",@"No list below.",@"Already at Home.",@"No bullet above to indent under."];
        NSMutableArray *warnings=[NSMutableArray array];
        NSString *reason=nil;
        BOOL any=NO;
        for(uint32_t i=0;i<4;i++){
            UIButton *item=arrangeButtons.arrangedSubviews[i];
            uint32_t code=blood_ios_arrange_reason(bookHandle,roots,count,i+1,hideCompleted,rootKey);
            item.enabled=!code;any|=item.enabled;
            NSString *target=i<2 && item.enabled?[self crossingTitle:i+1]:nil;
            NSString *hint=code==8?edges[i]:reasons[code<reasons.count?code:1];
            item.accessibilityHint=code?hint:target?[@"Moves into " stringByAppendingString:target]:nil;
            if(!reason && code && code!=8)reason=code>=10?[NSString stringWithFormat:@"%@: %@",item.accessibilityLabel,hint]:hint;
            if(target)[warnings addObject:[NSString stringWithFormat:@"%@ into %@",i?@"↓":@"↑",target]];
        }
        if(reason && !warnings.count)[warnings addObject:reason];
        else if(!any)[warnings addObject:@"No moves here. Try Back → Move."];
        selectionReason.text=[warnings componentsJoinedByString:@"\n"];
        selectionReason.hidden=!warnings.count;selectionReason.textColor=DetailInk();
        selectionHint.text=@"Arrange bullets";
        return selectionReason.text;
    }
    uint32_t plan=blood_ios_group_completion(bookHandle,roots,count);
    uint32_t offer=plan&255,changes=(plan>>8)&255,skipped=(plan>>16)&255;
    selectionComplete.tag=plan;selectionComplete.enabled=changes!=0;
    UIButtonConfiguration *config=selectionComplete.configuration;
    config.title=offer==2?@"Reopen":@"Complete";
    selectionComplete.configuration=config;
    selectionComplete.largeContentTitle=selectionComplete.accessibilityLabel=config.title;
    uint32_t length=(uint32_t)rowIndex.length/16+1;
    NSMutableData *allowed=[NSMutableData dataWithLength:length];
    selectionMove.enabled=blood_ios_group_destinations(bookHandle,roots,count,0,allowed.mutableBytes,length)==length && memchr(allowed.bytes,1,length);
    NSMutableArray *notes=[NSMutableArray array];
    if(!selectionMove.enabled)[notes addObject:@"No available move destination."];
    if(skipped)[notes addObject:[NSString stringWithFormat:@"%@ skips %u protected %@.",config.title,skipped,skipped==1?@"bullet":@"bullets"]];
    else if(!offer)[notes addObject:@"Can’t change completion. Check available space."];
    NSString *reason=[notes componentsJoinedByString:@" "];
    if(hideCompleted && (plan>>24))[notes addObject:@"Complete hides children without completing them."];
    else if(total>count && changes && !notes.count)[notes addObject:[NSString stringWithFormat:@"%@ affects checked bullets, not children.",config.title]];
    selectionReason.text=[notes componentsJoinedByString:@" "];
    selectionReason.hidden=!notes.count;
    selectionReason.textColor=skipped || !offer?UIColor.labelColor:DetailInk();
    selectionHint.text=[self pageSelected]?@"Tap a checked bullet to remove it":@"Tap to add or remove bullets";
    if(compact)selectionCount.accessibilityHint=selectionHint.text;
    return reason;
}
- (BOOL)pageSelected {
    uint32_t range[202];
    uint32_t n=blood_ios_select_range(bookHandle,0,0,3,rootKey,hideCompleted,range,202);
    return n && n==selectedBranches.length/4 && !memcmp(range+2,selectedBranches.bytes,selectedBranches.length);
}
- (void)applySelection:(uint32_t)plan style:(NSString *)style {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches] || field.markedTextRange || self.presentedViewController)return;
    uint32_t action=plan&255,changes=(plan>>8)&255,skipped=(plan>>16)&255;
    NSData *before=projection;
    uint32_t result=[self commitAppend:^uint32_t(uint64_t h){
        if(style){
            if(blood_ios_group_format(h,keys.bytes,keys.length/4,action)!=plan)return 0;
            return blood_ios_format_group(h,keys.bytes,keys.length/4,action);
        }
        if(blood_ios_group_completion(h,keys.bytes,keys.length/4)!=plan)return 0;
        return blood_ios_complete_group(h,keys.bytes,keys.length/4,action);
    }];
    if(!result){[self showReceipt:@"Couldn’t update the selection" key:nil];return;}
    returningRow=0;
    [self indexRows];[self endSelection];
    if(projection)[self restoreVisibleEditor:before];
    if(!style && action==1)[self finishFocusIfCompleted:keys.bytes count:keys.length/4];
    NSString *verb=style?@"Formatted":action==1?@"Completed":@"Reopened";
    NSString *message=skipped?[NSString stringWithFormat:@"%@ %u · Skipped %u",verb,changes,skipped]:[NSString stringWithFormat:@"%@ %u %@",verb,changes,changes==1?@"bullet":@"bullets"];
    if(style && (plan & (1<<24)))message=[message stringByAppendingString:@"\nMirrors updated"];
    [self showReceipt:message key:nil action:style?StyleChanged:CompletionChanged];
}
- (void)nestSelection:(UIKeyCommand *)command {
    [self moveSelection:command.modifierFlags&UIKeyModifierShift?2:1 kind:ChangeLevel];
}
- (void)stepSelection:(UIKeyCommand *)command {
    [self moveSelection:[command.input isEqual:UIKeyInputDownArrow]?2:1 kind:MoveOneStep];
}
- (void)moveSelection:(uint32_t)action kind:(SelectionMove)kind {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches] || field.markedTextRange || self.presentedViewController)return;
    uint32_t result=[self commitAppend:^uint32_t(uint64_t h){
        if(kind==ChangeLevel)return blood_ios_nest_group(h,keys.bytes,keys.length/4,action,self->hideCompleted,self->rootKey);
        if(kind==MoveOneStep)return blood_ios_step_group(h,keys.bytes,keys.length/4,action,self->hideCompleted,self->rootKey);
        return blood_ios_move_edge(h,keys.bytes,keys.length/4,action,self->hideCompleted,0);
    }];
    if(!result){
        NSString *reason=kind==ChangeLevel?(action==1?@"Can’t indent here":@"Can’t outdent here"):@"Couldn’t move the selection";
        selectionReason.text=reason;selectionReason.hidden=NO;
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,reason);return;
    }
    [self visitRow:result];
    selectionMoves++;selectionRedos=0;
    selectionButtons.hidden=YES;arrangeButtons.hidden=NO;
    NSString *message=action==1?@"Moved to top":@"Moved to bottom";
    if(kind!=MoveToEdge){
        uint32_t row[4]={0};blood_ios_scope(bookHandle,result,row,4);
        NSString *parent=QuickAddPreview([self titleForKey:row[3]],28);
        NSString *verb=kind==ChangeLevel?(action==1?@"Indented under":@"Outdented to"):(action==1?@"Moved up in":@"Moved down in");
        message=[NSString stringWithFormat:@"%@ %@",verb,parent.length?parent:@"Untitled"];
    }
    [self revealSelectionMove:message];
}
- (void)undoSelectionMove { [self replaySelectionMove:NO]; }
- (void)redoSelectionMove { [self replaySelectionMove:YES]; }
- (void)replaySelectionMove:(BOOL)redo {
    // Only this uninterrupted run of moves can be replayed without changing
    // the selected identities. Earlier history is still available after Done.
    if(!selectedBranches || ![self canSelectBranches] || self.presentedViewController || !(redo?selectionRedo:selectionUndo).enabled)return;
    uint16_t blank=0;uint32_t pos[4]={0};
    if(!blood_ios_edit(bookHandle,anchorKey,redo?10:9,&blank,0,pos,4))return;
    if(redo){selectionRedos--;selectionMoves++;}else{selectionMoves--;selectionRedos++;}
    [self saveOutline];[self indexRows];[self rebuildRows];
    [self revealSelectionMove:redo?@"Move redone":@"Move undone"];
}
- (void)revealSelectionMove:(NSString *)message {
    [self updateSelectionActions];
    [self resetSelectionCopy];[UIMenuSystem.mainSystem setNeedsRebuild];
    selectionHint.text=message;
    if(selectionHint.hidden && selectionReason.hidden){
        selectionReason.text=message;selectionReason.hidden=NO;
        [self.view layoutIfNeeded];
        NSData *keys=selectedBranches;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,3*NSEC_PER_SEC),dispatch_get_main_queue(),^{
            if(self->selectedBranches==keys && self->selectionReason.text==message)[self updateSelectionActions];
        });
    }
    [self.view layoutIfNeeded];[self showActiveRow];
    [self revealSelectedRows];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,message);
}
- (void)revealSelectedRows {
    for(int pass=0;pass<3;pass++){
        CGRect block=CGRectNull,first=CGRectNull;
        for(UIView *line in lines)if([line.accessibilityIdentifier isEqual:@"outline-selection"] && (line.tag==anchorKey || line.tag==edgeKey)){
            if(line.tag==anchorKey)first=line.frame;
            block=CGRectUnion(block,line.frame);
        }
        if(CGRectIsNull(first))break;
        CGFloat inset=[self pinnedWeekHeight];
        if(block.size.height+inset>paper.bounds.size.height)block=first;
        block.origin.y-=inset;block.size.height=MIN(paper.bounds.size.height,block.size.height+inset);
        if(CGRectContainsRect(paper.bounds,block))break;
        [paper scrollRectToVisible:block animated:NO];[self rebuildRows];
    }
}
- (NSArray *)selectionEdges {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches])return @[];
    uint32_t count=(uint32_t)keys.length/4;
    sqlite3_int64 revision=local.revision;
    __weak Editor *owner=self;
    uint32_t edges=blood_ios_group_edges(bookHandle,keys.bytes,count,hideCompleted),parent[4];
    BOOL compact=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    if(!blood_ios_scope(bookHandle,anchorKey,parent,4))return @[];
    NSString *within=QuickAddPreview([self titleForKey:parent[3]],30);
    const uint32_t *idx=rowIndex.bytes,*roots=keys.bytes;
    uint32_t range[4];blood_ios_scope(bookHandle,parent[3],range,4);
    uint32_t slot=range[0]+(parent[3]!=0);
    BOOL whole=YES;
    for(uint32_t i=0;i<count;i++){
        if(slot>=range[1] || idx[slot*4]!=roots[i]){whole=NO;break;}
        slot=idx[slot*4+3];
    }
    whole=whole && slot==range[1];
    NSMutableArray *moves=[NSMutableArray array];
    for(uint32_t action=1;action<=2;action++){
        BOOL top=action==1;
        UIAction *move=[UIAction actionWithTitle:top?@"Move to top":@"Move to bottom" image:[UIImage systemImageNamed:top?@"arrow.up.to.line":@"arrow.down.to.line"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->selectedBranches!=keys)return;
            if(e->local.revision!=revision){[e showReceipt:@"Reopen actions to check the selection" key:nil];return;}
            [e moveSelection:action kind:MoveToEdge];
        }];
        if(edges&action){if(!compact)move.subtitle=[@"Within " stringByAppendingString:within.length?within:@"Untitled"];}
        else {
            move.attributes=UIMenuElementAttributesDisabled;
            move.subtitle=edges?(top?@"Already at the top":@"Already at the bottom"):whole?@"Whole list selected":@"No available position";
        }
        [moves addObject:move];
    }
    return moves;
}
- (NSArray *)selectionActions {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches])return @[];
    const uint32_t *roots=keys.bytes;
    uint32_t date=[self calendarKey:NSDate.date],count=(uint32_t)keys.length/4;
    sqlite3_int64 revision=local.revision;
    __weak Editor *owner=self;
    UIAction *positions=[UIAction actionWithTitle:@"Arrange" image:[UIImage systemImageNamed:@"arrow.up.and.down.and.arrow.left.and.right"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(e && e->selectedBranches==keys)[e setArranging:YES];
    }];
    UIAction *pick=[UIAction actionWithTitle:@"Mirror to…" image:[UIImage systemImageNamed:@"square.on.square"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(e && e->selectedBranches==keys && e->local.revision==revision)[e pickDestinationForMirror:e->anchorKey];
    }];
    uint32_t length=(uint32_t)rowIndex.length/16+1;
    NSMutableData *allowed=[NSMutableData dataWithLength:length];
    if(blood_ios_group_destinations(bookHandle,keys.bytes,count,1,allowed.mutableBytes,length)!=length || !memchr(allowed.bytes,1,length)){
        pick.attributes=UIMenuElementAttributesDisabled;pick.subtitle=@"No available destination";
    }
    UIAction *all=[UIAction actionWithTitle:@"Select all on page" image:[UIImage systemImageNamed:@"checklist"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(e && e->selectedBranches==keys && e->local.revision==revision)[e selectRangeAction:3];
    }];
    all.subtitle=@"Visible top-level bullets and their branches";
    if([self pageSelected]){all.attributes=UIMenuElementAttributesDisabled;all.subtitle=@"All visible branches selected";}
    NSMutableArray *actions=[NSMutableArray arrayWithObjects:all,positions,nil];
    NSMutableSet *sources=[NSMutableSet set];
    for(uint32_t i=0;i<count;i++)[sources addObject:@(blood_ios_mirror_source(bookHandle,roots[i])?:roots[i])];
    NSArray *titles=@[@"To-do",@"Paragraph",@"Numbered list"];
    NSArray *icons=@[@"checkmark.square",@"text.alignleft",@"list.number"];
    NSArray *already=@[@"Already a to-do",@"Already a paragraph",@"Already numbered"];
    NSMutableArray *styles=[NSMutableArray array];
    for(uint32_t kind=2;kind<=4;kind++){
        uint32_t plan=blood_ios_group_format(bookHandle,keys.bytes,count,kind);
        if(!plan)continue;
        UIAction *style=[UIAction actionWithTitle:titles[kind-2] image:[UIImage systemImageNamed:icons[kind-2]] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->selectedBranches!=keys || e->local.revision!=revision)return;
            [e applySelection:plan style:a.title];
        }];
        uint32_t changed=(plan>>8)&255,skipped=(plan>>16)&255,details=plan>>24;
        if(!changed)style.attributes=UIMenuElementAttributesDisabled;
        NSMutableArray *summary=[NSMutableArray array];
        if(details&8)[summary addObject:@"Not enough space"];
        else if(changed)[summary addObject:[NSString stringWithFormat:@"Change %u %@",changed,details&1?@"+ mirrors":changed==1?@"bullet":@"bullets"]];
        if(details&2)[summary addObject:changed?[NSString stringWithFormat:@"%lu unchanged",(unsigned long)sources.count-changed-skipped]:already[kind-2]];
        if(skipped)[summary addObject:[NSString stringWithFormat:@"Skip %u %@",skipped,details&4?@"protected":@"locked"]];
        style.subtitle=[summary componentsJoinedByString:@" · "];
        [styles addObject:style];
    }
    if(styles.count)[actions addObject:[UIMenu menuWithTitle:@"Turn into" image:[UIImage systemImageNamed:@"textformat"] identifier:nil options:0 children:styles]];
    [actions addObject:pick];
    NSMutableArray *locks=[NSMutableArray array];
    for(uint32_t action=1;action<=2;action++){
        uint32_t plan=blood_ios_group_locks(bookHandle,roots,count,action),changed=plan&255;
        if(!changed)continue;
        UIAction *lock=[UIAction actionWithTitle:action==1?@"Lock…":@"Unlock…" image:[UIImage systemImageNamed:action==1?@"lock":@"lock.open"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->selectedBranches!=keys || e->local.revision!=revision)return;
            [e confirmSelectionLock:action plan:plan];
        }];
        lock.subtitle=[NSString stringWithFormat:@"%u %@",changed,changed==1?@"branch":@"branches"];
        [locks addObject:lock];
    }
    if(locks.count)[actions addObject:[UIMenu menuWithTitle:@"" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:locks]];
    uint32_t options=(disabledPlugins&DailyOff)?0:blood_ios_today_batch_actions(bookHandle,keys.bytes,count,date);
    for(uint32_t command=27;!(disabledPlugins&DailyOff) && command<=28;command++){
        BOOL mirror=command==28;
        uint16_t label[64];uint32_t n=blood_ios_action_title(command,label,64);
        UIAction *item=[UIAction actionWithTitle:[[NSString alloc] initWithCharacters:label length:n] image:[UIImage systemImageNamed:mirror?@"square.on.square":@"arrow.right"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->selectedBranches!=keys)return;
            if(e->local.revision!=revision || date!=[e calendarKey:NSDate.date]){[e showReceipt:@"Reopen Today to check the selection" key:nil];return;}
            [e sendToToday:e->anchorKey mirror:mirror];
        }];
        item.subtitle=mirror?@"Keep the originals and edit in both places":@"Move the selection with all its children";
        if(!(options&(1u<<command))){
            item.attributes=UIMenuElementAttributesDisabled;
            item.subtitle=mirror?@"Can’t mirror this selection to Today":blood_ios_at_today_end(bookHandle,keys.bytes,count,date)?@"Already at the end of Today":@"This selection can’t move as a group";
        }
        [actions addObject:item];
    }
    UIAction *trash=[UIAction actionWithTitle:@"Move to Trash…" image:[UIImage systemImageNamed:@"trash"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(e && e->selectedBranches==keys && e->local.revision==revision)[e confirmSelectionTrash];
    }];
    trash.attributes=UIMenuElementAttributesDestructive;
    [actions addObject:[UIMenu menuWithTitle:@"" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:@[trash]]];
    return actions;
}
- (void)confirmSelectionTrash {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches] || self.presentedViewController || field.markedTextRange)return;
    uint32_t info[7]={0},page=rootKey,count=(uint32_t)keys.length/4;
    sqlite3_int64 revision=local.revision;
    uint32_t status=blood_ios_group_trash(bookHandle,keys.bytes,count,page,hideCompleted || activeMirror || expandedMirrors.count,info,7);
    if(status!=1){
        NSArray *reasons=@[@"Reopen this copy and try again.",@"",@"Choose the bullets again.",@"Show completed bullets and close expanded mirrors first.",@"A lock protects a bullet or its original position.",@"A mirror or shared branch needs to stay in place.",@"This selection contains a link, file or plugin content.",@"Another note may link to this selection.",@"This copy contains data that may refer to a selected bullet.",@"Daily notes need to keep their dates.",@"Choose fewer than 30 bullets, including children.",@"Keep at least one bullet in this copy.",@"The original position can’t be saved for recovery.",@"There isn’t enough space to keep a recovery copy.",@"A bullet can’t be identified safely."];
        NSString *message=reasons[status<reasons.count?status:0];
        if(info[3] && ((status>=4 && status<=7) || status==9)){
            NSString *name=QuickAddPreview([self titleForKey:info[3]],40);
            if(name.length){
                if(status==5)message=[NSString stringWithFormat:@"Leave “%@” out. Select mirrors directly, without their source or a shared branch.",name];
                else message=[NSString stringWithFormat:@"“%@”\n%@",name,message];
            }
        }
        UIAlertController *notice=[UIAlertController alertControllerWithTitle:@"Nothing moved to Trash" message:message preferredStyle:UIAlertControllerStyleAlert];
        [notice addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
        [self presentViewController:notice animated:YES completion:nil];return;
    }
    NSData *offer=[NSData dataWithBytes:info length:sizeof info];
    uint32_t total=info[1];
    NSString *title=[NSString stringWithFormat:@"Move %u %@ to Trash?",total,total==1?@"bullet":@"bullets"];
    NSString *detail=info[2]?[NSString stringWithFormat:@"Includes %u hidden in folded branches. ",info[2]]:@"";
    const uint32_t *roots=keys.bytes;
    uint32_t mirrors=0;
    for(uint32_t i=0;i<count;i++)if(blood_ios_mirror_source(bookHandle,roots[i]))mirrors++;
    if(mirrors==1)detail=[detail stringByAppendingString:@"Includes one mirror. Its source stays. "];
    else if(mirrors)detail=[detail stringByAppendingFormat:@"Includes %u mirrors. Their sources stay. ",mirrors];
    detail=[detail stringByAppendingString:info[0]>1?@"Undo restores them together, or select them in Trash later.":@"You can undo this or restore from Trash later."];
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:@"Move to Trash" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        if(!self.view.window || self->selectedBranches!=keys || self->rootKey!=page || self->local.revision!=revision || ![self canSelectBranches] || self->field.markedTextRange || self->hideCompleted || self->activeMirror || self->expandedMirrors.count)return;
        uint32_t survivor=[self commitAppend:^uint32_t(uint64_t h){
            // A confirmation belongs to one book. Re-plan the SQLite staging
            // copy and compare counts and focus, never reuse its token live.
            if(h==self->bookHandle)return blood_ios_trash_group(h,keys.bytes,count,page,0,offer.bytes,7);
            uint32_t staged[7];
            if(blood_ios_group_trash(h,keys.bytes,count,page,0,staged,7)!=1 || memcmp(staged,offer.bytes,4*sizeof(uint32_t)))return 0;
            return blood_ios_trash_group(h,keys.bytes,count,page,0,staged,7);
        }];
        if(!survivor){[self showReceipt:@"Couldn’t move the selection. Check this copy." key:nil];return;}
        [self forgetRemovedRows];[self readBookmarks];[self indexRows];[self endSelection];
        [self loadRow:survivor selection:NSMakeRange(0,0)];
        [self showReceipt:[NSString stringWithFormat:@"Moved %u %@ to Trash",total,total==1?@"bullet":@"bullets"] key:nil action:Deleted];
        [self showActiveRow];
    }]];
    [self presentViewController:ask animated:YES completion:nil];
}
- (void)confirmSelectionLock:(uint32_t)action plan:(uint32_t)plan {
    NSData *keys=selectedBranches;
    if(!keys || ![self canSelectBranches] || self.presentedViewController || field.markedTextRange)return;
    sqlite3_int64 revision=local.revision;
    uint32_t changed=plan&255,skipped=(plan>>8)&255,outside=plan>>16;
    BOOL protect=action==1;
    NSString *verb=protect?@"Lock":@"Unlock";
    NSString *title=[NSString stringWithFormat:@"%@ %u %@?",verb,changed,changed==1?@"branch":@"branches"];
    NSString *detail=outside?[NSString stringWithFormat:@"Mirrors: %u%@ %@ elsewhere will also %@. ",outside,outside==65535?@"+":@"",outside==1?@"bullet":@"bullets",protect?@"lock":@"unlock"]:@"";
    if(skipped)detail=[detail stringByAppendingFormat:@"%u other %@ won’t change. ",skipped,skipped==1?@"branch":@"branches"];
    detail=[detail stringByAppendingString:protect?@"Locks include hidden children.":@"Children with their own locks stay protected."];
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:verb style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        if(self->selectedBranches!=keys || ![self canSelectBranches] || self->field.markedTextRange)return;
        if(self->local.revision!=revision || ![self commitAppend:^uint32_t(uint64_t h){
            if(blood_ios_group_locks(h,keys.bytes,keys.length/4,action)!=plan)return 0;
            return blood_ios_lock_group(h,keys.bytes,keys.length/4,action);
        }]){[self showReceipt:@"Couldn’t change locks. Check the selection." key:nil];return;}
        [self->heights removeAllObjects];[self endSelection];
        [self loadRow:self->activeRow selection:self->field.selectedRange];
        NSString *message=[NSString stringWithFormat:@"%@ %u %@",protect?@"Locked":@"Unlocked",changed,changed==1?@"branch":@"branches"];
        [self showReceipt:message key:nil action:protect?Protected:Unprotected];
    }]];
    [self presentViewController:ask animated:YES completion:nil];
}
- (void)sendToToday:(uint32_t)key mirror:(BOOL)mirror {
    if(field.markedTextRange || self.presentedViewController || [self pendingDayText] || local.locked || local.unsaved || labCopy || (disabledPlugins&DailyOff))return;
    [field resignFirstResponder];[self storeRow];
    uint32_t date=[self calendarKey:NSDate.date];
    NSData *keys=selectedBranches;
    uint32_t count=keys?(uint32_t)keys.length/4:1;
    uint32_t choices=keys?blood_ios_today_batch_actions(bookHandle,keys.bytes,count,date):[self todayActions:key];
    if(local.unsaved || !(choices&(1u<<(mirror?28:27)))){[self showReceipt:@"Can’t add this selection to Today" key:nil];return;}
    NSMutableData *ids=[[self newOutlineIDs:YES] mutableCopy];
    for(uint32_t i=1;i<count;i++)[ids appendData:[self newOutlineIDs:NO]];
    NSData *label=[[self fullDay:date] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
    CGPoint offset=paper.contentOffset;
    NSUInteger slot=[visibleKeys indexOfObject:@(key)];
    uint32_t result=[self commitAppend:^uint32_t(uint64_t h){
        if(keys)return blood_ios_today_batch(h,keys.bytes,count,date,mirror,label.bytes,label.length/2,ids.bytes,ids.length,stamp);
        return blood_ios_to_today(h,key,date,mirror,label.bytes,label.length/2,ids.bytes,ids.length,stamp);
    }];
    if(!result){[self showReceipt:mirror?@"Couldn’t mirror to Today":@"Couldn’t move to Today" key:nil];return;}
    [self finishPlacement:result mirror:mirror destination:@"Today" slot:slot offset:offset];
}
- (void)finishPlacement:(uint32_t)result mirror:(BOOL)mirror destination:(NSString *)name slot:(NSUInteger)slot offset:(CGPoint)offset {
    NSData *keys=selectedBranches;
    uint32_t count=keys?(uint32_t)keys.length/4:1;
    // A leading run already at the end of the destination stays in place. Blood
    // returns the first moved occurrence, not necessarily the first pick.
    uint32_t changed=count;
    if(keys && !mirror){
        const uint32_t *roots=keys.bytes;
        while(changed>1 && roots[count-changed]!=result)changed--;
    }
    [self indexRows];
    if(keys)[self endSelection];
    uint32_t next=activeRow;
    if(![visibleKeys containsObject:@(next)])next=visibleKeys.count?[visibleKeys[MIN(slot,visibleKeys.count-1)] unsignedIntValue]:0;
    [self loadRow:next selection:next==activeRow?field.selectedRange:NSMakeRange(0,0)];
    paper.contentOffset=CGPointMake(0,MIN(offset.y,MAX(0,paper.contentSize.height-paper.bounds.size.height)));
    NSString *message=[NSString stringWithFormat:mirror?@"Mirrored to %@":@"Moved to %@",name];
    if(count>1)message=[NSString stringWithFormat:mirror?@"Mirrored %u to %@":@"Moved %u to %@",changed,name];
    [self showReceipt:message key:@(result) action:mirror?Mirrored:Moved];
}
// Quick add, Today and OPML use deterministic, ID-allocating patches. Save
// an isolated copy before repeating the operation on the live undo stack.
- (uint32_t)commitAppend:(uint32_t (^)(uint64_t))append {
    if(local.locked)return 0;
    if(local){
        NSData *snapshot=BookBytes(bookHandle);
        uint64_t staged=snapshot?blood_ios_restore(snapshot.bytes,snapshot.length):0;
        if(!staged)return 0;
        uint32_t appended=append(staged);
        BOOL unsaved=local.unsaved;NSString *status=local.status;
        if(appended)[local save:staged];
        blood_ios_drop_book(staged);
        if(!appended || local.unsaved){local.unsaved=unsaved;local.status=status;return 0;}
    }
    return append(bookHandle);
}
#if TARGET_OS_SIMULATOR
- (uint32_t)commitLabCreation:(NSDictionary *)command append:(uint32_t (^)(uint64_t))append {
    if(![self canQueueStructure])return 0;
    NSDictionary *journal=local.lab;
    uint32_t result=[self commitAppend:^uint32_t(uint64_t handle){
        uint32_t key=append(handle);
        if(!key || ![command[@"id"] isEqual:PhysicalID(handle,key)])return 0;
        // Save the journal with the staged book. Replaying into the live
        // history must not queue another creation.
        if(handle!=self->bookHandle){
            LabRecord(self->local,handle,0,command);
            if(self->local.lab[@"invalid"])return 0;
        }
        return key;
    }];
    if(!result)local.lab=journal;
    else [self markPendingSync];
    return result;
}
#endif
- (uint32_t)appendText:(NSString *)text destination:(uint64_t)parent staged:(BOOL)staged {
    NSData *data=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    if(!data.length)return 0;
    BOOL dated=parent>=TodayDestination,account=snapshotMode;
    uint32_t day=parent>TodayDestination?(uint32_t)parent:[self calendarKey:NSDate.date];
    // The staged SQLite write and the live history must receive the same IDs.
    NSData *ids=account?[self newOutlineIDs:dated]:nil;
    NSData *label=account && dated?[[self fullDay:day] dataUsingEncoding:NSUTF16LittleEndianStringEncoding]:nil;
    uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
#if TARGET_OS_SIMULATOR
    if(labCopy){
        if(!staged || !parent || dated || !blood_ios_can_insert(bookHandle,(uint32_t)parent,3))return 0;
        NSString *target=PhysicalID(bookHandle,(uint32_t)parent);
        if(!target)return 0;
        NSString *uuid=[[NSString alloc] initWithData:ids encoding:NSASCIIStringEncoding];
        NSDictionary *command=@{@"kind":@"insert",@"id":uuid,@"parentId":target,@"text":text,@"createdAt":@(stamp)};
        return [self commitLabCreation:command append:^uint32_t(uint64_t handle){
            return blood_ios_account_capture(handle,(uint32_t)parent,data.bytes,data.length/2,ids.bytes,ids.length,stamp);
        }];
    }
#endif
    uint32_t (^append)(uint64_t)=^uint32_t(uint64_t handle){
        if(account && dated)return blood_ios_account_capture_day(handle,day,label.bytes,label.length/2,data.bytes,data.length/2,ids.bytes,ids.length,stamp);
        if(account)return blood_ios_account_capture(handle,(uint32_t)parent,data.bytes,data.length/2,ids.bytes,ids.length,stamp);
        return dated?blood_ios_capture_day(handle,day,data.bytes,data.length/2):blood_ios_capture(handle,(uint32_t)parent,data.bytes,data.length/2);
    };
    return staged?[self commitAppend:append]:append(bookHandle);
}
- (void)capture {
    uint64_t initial=(disabledPlugins&DailyOff)?0:TodayDestination;
    if(field.markedTextRange || self.presentedViewController || local.locked)return;
    [self storeRow];if([self pendingDayText])return;
    BOOL linked=labCopy;
    if(linked){
        if(![self canQueueStructure]){[self transferError:@"Review sync before adding another bullet."];return;}
        uint32_t key=rootKey?:activeRow;
        initial=blood_ios_can_insert(bookHandle,key,3)?key:0;
    }
    [field resignFirstResponder];
    __weak Editor *owner=self;
    [self clearReceipt];
    __block NSNumber *addedTo=nil;
    __block uint32_t added=0;
    __block NSString *name=nil;
    BOOL dailyEnabled=!(disabledPlugins&DailyOff);
    uint64_t account=snapshotMode?bookHandle:0;
    NSString *(^titleFor)(uint64_t)=^NSString *(uint64_t key){
        if(linked && (!key || key>=TodayDestination))return nil;
        if(key>=TodayDestination&&!dailyEnabled)return nil;
        if(account && key && key<TodayDestination && (!owner || !blood_ios_can_insert(account,(uint32_t)key,3)))return nil;
        return key==TodayDestination?@"Today":key>TodayDestination?[owner dayLabel:(uint32_t)key]:[owner titleForKey:(uint32_t)key];
    };
    // Pin Today to the date shown when composing, even if the draft survives midnight.
    uint64_t target=initial==TodayDestination?TodayDestination+[self calendarKey:NSDate.date]:initial;
    UINavigationController *nav=QuickAdd([local.name stringByAppendingString:@".draft"],target,account,titleFor,^UIViewController *(void (^choose)(uint64_t)){
        OutlineFind *picker=[owner finder];picker.choosing=YES;picker.writableOnly=account!=0;picker.requireParent=linked;
        picker.open=^(uint64_t key,NSString *q,BOOL here){choose(key==TodayDestination?TodayDestination+[owner calendarKey:NSDate.date]:key);};return picker;
    },^BOOL(uint64_t parent,NSString *text){
        Editor *e=owner;if(!e||e->local.locked||e->local.unsaved||![e canQueueStructure])return NO;
        uint32_t today=parent>TodayDestination?(uint32_t)parent:[e calendarKey:NSDate.date];
        addedTo=nil;
        added=[e appendText:text destination:parent staged:YES];
        if(!added)return NO;
        addedTo=@(parent>=TodayDestination?blood_ios_day(e->bookHandle,today,0):(uint32_t)parent);
        name=QuickAddPreview(titleFor(parent),24);
        if(e->emptyDay==today && parent>=TodayDestination){
            e->emptyDay=0;e->rootKey=addedTo.unsignedIntValue;
            [e loadRow:added selection:NSMakeRange(text.length,0)];
        }else{[e indexRows];[e rebuildRows];}
        return YES;
    },^{
        Editor *e=owner;if(!e)return;
        [e clearReceipt];
        if(!addedTo||(e->local&&[NSUserDefaults.standardUserDefaults dictionaryForKey:[e->local.name stringByAppendingString:@".draft"]]))return;
        if(account){
            NSString *message=linked?@"Saved on this device · Not synced":[NSString stringWithFormat:@"Added to %@",name];
            [e showReceipt:message key:@(added) action:Captured];return;
        }
        if(addedTo.unsignedIntValue==e->rootKey)return;
        if(!e->local)return;
        [e showReceipt:[NSString stringWithFormat:@"Added to %@ · Go there",name] key:addedTo];
    });
    [self presentViewController:nav animated:YES completion:nil];
}
