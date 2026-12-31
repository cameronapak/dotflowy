// Blood owns the sequence and redaction. UIKit keeps only the visible
// points on screen, including when a presenter reveals a very wide page.
@interface SlidePoint : UITableViewCell
@property(nonatomic,strong) UITextView *body;
@property(nonatomic,strong) UILabel *marker;
@property(nonatomic,strong) UIImageView *arrow;
@property(nonatomic,strong) NSLayoutConstraint *indent,*trailing,*arrowY,*markerY;
@end
@implementation SlidePoint
- (instancetype)initWithStyle:(UITableViewCellStyle)style reuseIdentifier:(NSString *)identifier {
    if(!(self=[super initWithStyle:style reuseIdentifier:identifier]))return nil;
    NSTextStorage *storage=[NSTextStorage new];InlineLayout *layout=[InlineLayout new];
    NSTextContainer *box=[[NSTextContainer alloc] initWithSize:CGSizeMake(0,CGFLOAT_MAX)];
    box.widthTracksTextView=YES;[layout addTextContainer:box];[storage addLayoutManager:layout];
    _body=[[UITextView alloc] initWithFrame:CGRectZero textContainer:box];
    layout.slide=_body;
    _body.scrollEnabled=NO;_body.editable=NO;_body.selectable=NO;_body.userInteractionEnabled=NO;
    _body.backgroundColor=UIColor.clearColor;
    _marker=[UILabel new];_arrow=[UIImageView new];
    UIView *v=self.contentView;
    for(UIView *item in @[_body,_marker,_arrow]){item.translatesAutoresizingMaskIntoConstraints=NO;item.isAccessibilityElement=NO;[v addSubview:item];}
    [NSLayoutConstraint activateConstraints:@[
        _indent=[_body.leadingAnchor constraintEqualToAnchor:v.leadingAnchor constant:17],
        _trailing=[_body.trailingAnchor constraintEqualToAnchor:v.trailingAnchor constant:-17],
        [_body.topAnchor constraintEqualToAnchor:v.topAnchor],[_body.bottomAnchor constraintEqualToAnchor:v.bottomAnchor],
        [_marker.leadingAnchor constraintEqualToAnchor:v.leadingAnchor constant:24],_markerY=[_marker.centerYAnchor constraintEqualToAnchor:v.topAnchor constant:24],
        [_arrow.trailingAnchor constraintEqualToAnchor:v.trailingAnchor constant:-18],
        _arrowY=[_arrow.centerYAnchor constraintEqualToAnchor:v.topAnchor constant:24]]];
    return self;
}
@end

@interface Presentation : UIViewController <UITableViewDataSource,UITableViewDelegate,UIGestureRecognizerDelegate>
@property(nonatomic) uint64_t plan,book;
@property(nonatomic) uint32_t disabled;
@property(nonatomic,copy) NSData *keys,*completed,*ordinals;
@property(nonatomic,copy) NSDictionary<NSNumber *,NSNumber *> *slots;
@property(nonatomic,copy) NSDictionary<NSString *,NSNumber *> *tagColors;
@property(nonatomic,copy) UIImage *(^sourceIcon)(uint32_t,NSString **);
@end

@implementation Presentation {
    UITableView *stage;
    UIButton *back,*next,*parent,*options;
    UILabel *progress,*destination;
    NSIndexPath *zoomTarget;
    uint32_t step,total,frame[10003],forward,upcoming;
    NSCache<NSNumber *,NSArray *> *captions;
    NSMutableData *scratch;
    BOOL priorIdleSetting;
    CFTimeInterval finishAfter;
}
- (void)dealloc { if(_plan)blood_ios_drop_book(_plan); }
- (BOOL)canBecomeFirstResponder { return YES; }
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];[self becomeFirstResponder];
    priorIdleSetting=UIApplication.sharedApplication.idleTimerDisabled;
    UIApplication.sharedApplication.idleTimerDisabled=YES;
}
- (void)viewDidDisappear:(BOOL)animated {
    [super viewDidDisappear:animated];UIApplication.sharedApplication.idleTimerDisabled=priorIdleSetting;
}
- (void)close { [self dismissViewControllerAnimated:YES completion:nil]; }
- (BOOL)accessibilityPerformEscape { [self close];return YES; }
- (NSArray *)keyCommands {
    return @[[UIKeyCommand keyCommandWithInput:UIKeyInputLeftArrow modifierFlags:0 action:@selector(previous)],
             [UIKeyCommand keyCommandWithInput:UIKeyInputRightArrow modifierFlags:0 action:@selector(advance)],
             [UIKeyCommand keyCommandWithInput:UIKeyInputEscape modifierFlags:0 action:@selector(close)]];
}
- (void)previous { if(step)[self navigate:1 occurrence:0]; }
- (void)advance { if(forward)[self navigate:2 occurrence:0]; }
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)other {
    return other==stage.panGestureRecognizer;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=PageColor();self.view.tintColor=AccentInk();
    captions=[NSCache new];captions.totalCostLimit=2*1024*1024;
    scratch=[NSMutableData dataWithLength:131072];
    __weak Presentation *owner=self;
    UIButton *exit=SheetAction(@"Exit presentation",@"xmark",NO,^{[owner close];});
    options=SheetAction(@"Presentation settings",@"slider.horizontal.3",NO,^{});
    options.showsMenuAsPrimaryAction=YES;
    parent=[UIButton buttonWithType:UIButtonTypeSystem];
    parent.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraLarge;
    parent.showsLargeContentViewer=YES;
    [parent addInteraction:[UILargeContentViewerInteraction new]];
    [parent setImage:[UIImage systemImageNamed:@"chevron.left"] forState:UIControlStateNormal];
    parent.titleLabel.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
    parent.titleLabel.adjustsFontForContentSizeCategory=YES;
    parent.titleLabel.lineBreakMode=NSLineBreakByTruncatingTail;
    [parent setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [parent addAction:[UIAction actionWithHandler:^(UIAction *a){
        [owner navigate:3 occurrence:0];
    }] forControlEvents:UIControlEventTouchUpInside];
    stage=[[UITableView alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
    stage.backgroundColor=UIColor.clearColor;stage.separatorStyle=UITableViewCellSeparatorStyleNone;
    stage.rowHeight=UITableViewAutomaticDimension;stage.estimatedRowHeight=72;
    stage.contentInset=UIEdgeInsetsMake(0,0,24,0);
    stage.dataSource=self;stage.delegate=self;
    [stage registerClass:SlidePoint.class forCellReuseIdentifier:@"point"];
    for(NSNumber *left in @[@YES,@NO]){
        UISwipeGestureRecognizer *swipe=[[UISwipeGestureRecognizer alloc] initWithTarget:self action:left.boolValue?@selector(advance):@selector(previous)];
        swipe.direction=left.boolValue?UISwipeGestureRecognizerDirectionLeft:UISwipeGestureRecognizerDirectionRight;
        swipe.delegate=self;[stage addGestureRecognizer:swipe];
    }
    back=SheetAction(@"Previous",@"chevron.left",NO,^{[owner previous];});
    next=SheetAction(@"Next",nil,YES,^{
        Presentation *page=owner;if(!page)return;
        if(page->forward)[page advance];else if(CACurrentMediaTime()>=page->finishAfter)[page close];
    });
    [next.widthAnchor constraintEqualToConstant:132].active=YES;
    progress=[UILabel new];progress.textColor=DetailInk();
    progress.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont monospacedDigitSystemFontOfSize:16 weight:UIFontWeightMedium] maximumPointSize:24];
    progress.adjustsFontForContentSizeCategory=YES;
    progress.adjustsFontSizeToFitWidth=YES;progress.minimumScaleFactor=.75;
    [progress setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    destination=[UILabel new];destination.textColor=AccentInk();
    destination.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    destination.adjustsFontForContentSizeCategory=YES;destination.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraLarge;
    destination.isAccessibilityElement=NO;
    UIStackView *status=[[UIStackView alloc] initWithArrangedSubviews:@[progress,destination]];status.axis=UILayoutConstraintAxisVertical;
    [destination setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    UIStackView *bar=[[UIStackView alloc] initWithArrangedSubviews:@[status,back,next]];
    bar.spacing=12;bar.alignment=UIStackViewAlignmentCenter;
    [progress setContentHuggingPriority:240 forAxis:UILayoutConstraintAxisHorizontal];
    [destination setContentHuggingPriority:240 forAxis:UILayoutConstraintAxisHorizontal];
    for(UIView *view in @[exit,options,parent,stage,bar]){view.translatesAutoresizingMaskIntoConstraints=NO;[self.view addSubview:view];}
    UILayoutGuide *safe=self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [exit.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16],[exit.topAnchor constraintEqualToAnchor:safe.topAnchor constant:6],
        [options.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],[options.centerYAnchor constraintEqualToAnchor:exit.centerYAnchor],
        [parent.leadingAnchor constraintEqualToAnchor:exit.trailingAnchor constant:12],[parent.trailingAnchor constraintEqualToAnchor:options.leadingAnchor constant:-12],
        [parent.centerYAnchor constraintEqualToAnchor:exit.centerYAnchor],[parent.heightAnchor constraintEqualToConstant:44],
        [stage.topAnchor constraintEqualToAnchor:exit.bottomAnchor constant:8],[stage.bottomAnchor constraintEqualToAnchor:bar.topAnchor constant:-10],
        [stage.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],[stage.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor],
        [bar.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor constant:-10],[bar.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:24],
        [bar.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16]]];
    [self registerForTraitChanges:@[UITraitPreferredContentSizeCategory.class] withHandler:^(__kindof Presentation *p,UITraitCollection *previous){
        NSIndexPath *anchor=p->zoomTarget?:p->stage.indexPathsForVisibleRows.lastObject;
        [p->stage reloadData];[p->stage layoutIfNeeded];
        if(anchor)dispatch_async(dispatch_get_main_queue(),^{
            if(anchor.row<[p->stage numberOfRowsInSection:0])[p->stage scrollToRowAtIndexPath:anchor atScrollPosition:UITableViewScrollPositionTop animated:NO];
        });
    }];
    [self settings];[self navigate:0 occurrence:0];
}
- (void)scrollViewDidScroll:(UIScrollView *)view {
    // The arrow lives on the first line. A visible tail isn't a cue.
    SlidePoint *target=zoomTarget?(SlidePoint *)[stage cellForRowAtIndexPath:zoomTarget]:nil;
    destination.hidden=!zoomTarget || (target && CGRectContainsRect(stage.bounds,[target.arrow convertRect:target.arrow.bounds toView:stage]));
}
- (BOOL)enabled:(NSString *)name {
    if([name isEqual:@"Source icons"])return [NSUserDefaults.standardUserDefaults boolForKey:@"Slides.ShowSources"];
    return ![NSUserDefaults.standardUserDefaults boolForKey:[@"Slides.Hide." stringByAppendingString:name]];
}
- (void)settings {
    __weak Presentation *owner=self;
    NSMutableArray *items=[NSMutableArray array];
    for(NSString *name in @[@"Parent",@"Progress",@"Mirror counts",@"Source icons"]){
        if(!_ordinals && [name isEqual:@"Mirror counts"])continue;
        BOOL sources=[name isEqual:@"Source icons"];
        if(sources && !_sourceIcon)continue;
        UIAction *toggle=[UIAction actionWithTitle:[name isEqual:@"Parent"]?@"Parent link":name image:nil identifier:nil handler:^(UIAction *a){
            Presentation *page=owner;if(!page)return;
            if(sources)[NSUserDefaults.standardUserDefaults setBool:![page enabled:name] forKey:@"Slides.ShowSources"];
            else [NSUserDefaults.standardUserDefaults setBool:[page enabled:name] forKey:[@"Slides.Hide." stringByAppendingString:name]];
            [page settings];
            [page->options.contextMenuInteraction updateVisibleMenuWithBlock:^UIMenu *(UIMenu *old){return page->options.menu;}];
            [page navigate:0 occurrence:0];
        }];
        toggle.attributes=UIMenuElementAttributesKeepsMenuPresented;
        if(sources)toggle.subtitle=[NSUserDefaults.standardUserDefaults boolForKey:@"HideAIIcons"]?@"AI notes use a sparkle instead of a logo":@"Show which AI or app created a note";
        toggle.state=[self enabled:name]?UIMenuElementStateOn:UIMenuElementStateOff;
        [items addObject:toggle];
    }
    options.menu=[UIMenu menuWithTitle:@"Show in presentations" children:items];
}
- (uint32_t)key:(uint32_t)occurrence {
    if(!occurrence || occurrence>_keys.length/4)return 0;
    return ((const uint32_t *)_keys.bytes)[occurrence-1];
}
- (NSArray *)runs:(uint32_t)key {
    if(!key)return @[@"Home",NSData.data];
    NSArray *cached=[captions objectForKey:@(key)];if(cached)return cached;
    for(;;){
        uint32_t capacity=scratch.length/4;
        uint16_t *buf=scratch.mutableBytes;
        uint32_t length=blood_ios_slide_runs(_book,key,buf,capacity,buf+capacity,capacity,_disabled);
        if(length){
            NSArray *runs=@[[[NSString alloc] initWithCharacters:buf length:length],[NSData dataWithBytes:buf+capacity length:length*2]];
            [captions setObject:runs forKey:@(key) cost:length*4];return runs;
        }
        if(capacity>=1048576)return @[@"Note unavailable",NSData.data];
        scratch.length=4194304;
    }
}
- (NSString *)caption:(uint32_t)key {
    return [self runs:key].firstObject;
}
- (void)navigate:(uint32_t)action occurrence:(uint32_t)occurrence {
    uint32_t nav[5];
    if(!blood_ios_slide_nav(_plan,step,action,occurrence,nav,5))return;
    uint32_t index=nav[0];forward=nav[2];upcoming=nav[3];
    BOOL same=total && step==index;
    uint32_t last=frame[0],count=frame[2];frame[2]=UINT32_MAX;
    uint32_t n=blood_ios_slide(_plan,1,index,frame,10003);
    if(!n || index>=n || frame[2]>=10000 || !frame[0] || frame[0]!=nav[4] || forward>4){[self close];return;}
    total=n;step=index;
    parent.hidden=!nav[1] || ![self enabled:@"Parent"];
    if(!parent.hidden){
        NSString *title=QuickAddPreview([self caption:[self key:frame[1]]],60);
        [parent setTitle:[@"  " stringByAppendingString:title] forState:UIControlStateNormal];
        parent.largeContentTitle=parent.accessibilityLabel=[@"Back to " stringByAppendingString:title];
    }
    back.enabled=step>0;
    NSString *label=@[@"Finish",@"Next",@"Zoom in",@"Zoom out",@"Return"][forward];
    UIButtonConfiguration *config=next.configuration;
    config.title=label;next.accessibilityLabel=next.largeContentTitle=label;
    zoomTarget=nil;
    if(upcoming)for(uint32_t j=0;j<frame[2];j++)if(frame[j+3]==upcoming){zoomTarget=[NSIndexPath indexPathForRow:j+1 inSection:0];break;}
    next.accessibilityHint=upcoming?QuickAddPreview([self caption:[self key:upcoming]],48):nil;
    destination.text=upcoming?[@"Next: " stringByAppendingString:next.accessibilityHint]:nil;
    destination.hidden=YES;
    next.configuration=config;
    progress.hidden=![self enabled:@"Progress"];
    progress.text=[NSString stringWithFormat:@"%u / %u",step+1,total];
    progress.accessibilityLabel=[NSString stringWithFormat:@"Step %u of %u",step+1,total];
    [stage reloadData];[stage layoutIfNeeded];[self scrollViewDidScroll:stage];
    if(same)return;
    if(!forward && last)finishAfter=CACurrentMediaTime()+.32;
    NSUInteger reveal=last==frame[0] && frame[2]!=count?frame[2]:0;
    if(frame[0]!=last)for(uint32_t j=0;j<frame[2];j++)if(frame[j+3]==last){reveal=j+1;break;}
    NSIndexPath *path=[NSIndexPath indexPathForRow:reveal inSection:0];
    if(!reveal)[stage setContentOffset:CGPointMake(0,-stage.adjustedContentInset.top) animated:NO];
    else {
        CGRect row=[stage rectForRowAtIndexPath:path];
        CGFloat room=stage.bounds.size.height-stage.adjustedContentInset.top-stage.adjustedContentInset.bottom;
        if(CGRectGetMinY(row)<stage.contentOffset.y || CGRectGetMaxY(row)>stage.contentOffset.y+room)
            [stage scrollToRowAtIndexPath:path atScrollPosition:row.size.height>room?UITableViewScrollPositionTop:UITableViewScrollPositionNone animated:NO];
    }
    [stage layoutIfNeeded];
    UITableViewCell *target=[stage cellForRowAtIndexPath:path];
    if(last && last!=frame[0] && !UIAccessibilityIsReduceMotionEnabled()){
        stage.alpha=.5;stage.transform=CGAffineTransformMakeScale(reveal?1.025:.975,reveal?1.025:.975);
        [UIView animateWithDuration:.18 delay:0 options:UIViewAnimationOptionCurveEaseOut|UIViewAnimationOptionAllowUserInteraction|UIViewAnimationOptionBeginFromCurrentState animations:^{self->stage.alpha=1;self->stage.transform=CGAffineTransformIdentity;} completion:nil];
    }else if(target && last==frame[0] && frame[2]>count && !UIAccessibilityIsReduceMotionEnabled()){
        target.alpha=0;target.transform=CGAffineTransformMakeTranslation(0,-6);
        [UIView animateWithDuration:.18 delay:0 options:UIViewAnimationOptionCurveEaseOut|UIViewAnimationOptionAllowUserInteraction animations:^{target.alpha=1;target.transform=CGAffineTransformIdentity;} completion:nil];
    }
    UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,target);
}
- (NSInteger)tableView:(UITableView *)table numberOfRowsInSection:(NSInteger)section {return total?frame[2]+1:0;}
- (NSIndexPath *)tableView:(UITableView *)table willSelectRowAtIndexPath:(NSIndexPath *)path {
    return path.row && blood_ios_slide_branch(_plan,frame[path.row+2])?path:nil;
}
- (void)tableView:(UITableView *)table didSelectRowAtIndexPath:(NSIndexPath *)path {
    [table deselectRowAtIndexPath:path animated:NO];
    if(path.row && path.row<=frame[2])[self navigate:4 occurrence:frame[path.row+2]];
}
- (UITableViewCell *)tableView:(UITableView *)table cellForRowAtIndexPath:(NSIndexPath *)path {
    SlidePoint *cell=[table dequeueReusableCellWithIdentifier:@"point" forIndexPath:path];
    [cell.layer removeAllAnimations];cell.alpha=1;cell.transform=CGAffineTransformIdentity;
    cell.backgroundColor=UIColor.clearColor;
    BOOL title=!path.row;
    uint32_t occurrence=title?frame[0]:frame[path.row+2],key=[self key:occurrence];
    BOOL zoom=!title && blood_ios_slide_branch(_plan,occurrence);
    cell.selectionStyle=zoom?UITableViewCellSelectionStyleDefault:UITableViewCellSelectionStyleNone;
    NSUInteger slot=_slots[@(key)].unsignedIntegerValue;
    BOOL done=key && slot<_completed.length/4 && ((const uint32_t *)_completed.bytes)[slot];
    uint32_t ordinal=!title && slot<_ordinals.length/4?((const uint32_t *)_ordinals.bytes)[slot]:0;
    BOOL task=key && (blood_ios_row_policy(_book,key)&8);
    NSArray *runs=[self runs:key];
    NSString *text=runs.firstObject;
    NSData *flags=runs.lastObject;
    NSString *marker=ordinal?[NSString stringWithFormat:@"%u.",ordinal]:title?@"":@"•";
    BOOL accessible=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    UIFont *font=title?[UIFont preferredFontForTextStyle:UIFontTextStyleLargeTitle]:ReadingFont();
    if(!title && !accessible)font=[font fontWithSize:font.pointSize*1.22];
    font=[UIFont fontWithName:@"Geist-Regular" size:font.pointSize]?:font;
    UIFont *bold=[UIFont fontWithDescriptor:[font.fontDescriptor fontDescriptorByAddingAttributes:@{@"NSCTFontVariationAttribute":@{@(0x77676874):@700}}] size:font.pointSize];
    if(title)font=bold;
    cell.marker.font=font;cell.marker.text=marker;cell.marker.textColor=occurrence==upcoming?AccentInk():DetailInk();
    if(task && !ordinal){
        NSTextAttachment *check=[NSTextAttachment new];
        check.image=[[UIImage systemImageNamed:done?@"checkmark.square.fill":@"square" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:MIN(30,font.pointSize*.9)]] imageWithTintColor:cell.marker.textColor renderingMode:UIImageRenderingModeAlwaysOriginal];
        CGSize size=check.image.size;
        check.bounds=CGRectMake(0,(font.capHeight-size.height)/2,size.width,size.height);
        cell.marker.attributedText=[NSAttributedString attributedStringWithAttachment:check];
    }
    CGFloat edge=ceil(MAX(9,blood_ios_inset(32,ReadingFont().pointSize)+1));
    cell.body.textContainerInset=UIEdgeInsetsMake(10,edge-5,10,edge-5);
    cell.indent.constant=24-edge+((marker.length || task)?ceil(MAX(MIN(32,font.pointSize*1.28),cell.marker.intrinsicContentSize.width+10)):0);
    cell.arrow.image=zoom?[UIImage systemImageNamed:occurrence==upcoming?@"arrow.up.left.and.arrow.down.right.circle.fill":@"chevron.right" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:accessible?23:17]]:nil;
    cell.arrow.tintColor=occurrence==upcoming?AccentInk():DetailInk();
    cell.markerY.constant=cell.arrowY.constant=10+font.lineHeight*.5;cell.trailing.constant=edge-(zoom?53:24);
    NSMutableParagraphStyle *style=[NSMutableParagraphStyle new];style.lineBreakMode=NSLineBreakByWordWrapping;
    style.lineSpacing=3;
    BOOL muted=done || (!title && blood_ios_slide_faded(_plan,occurrence));
    NSMutableAttributedString *line=[[NSMutableAttributedString alloc] initWithString:text attributes:@{NSFontAttributeName:font,NSParagraphStyleAttributeName:style,NSForegroundColorAttributeName:muted?DetailInk():UIColor.labelColor}];
    const uint16_t *styles=flags.bytes;
    for(NSUInteger i=0,j;i<flags.length/2;i=j){
        unsigned f=styles[i];
        for(j=i+1;j<flags.length/2 && styles[j]==f;j++){}
        if(!f)continue;
        NSRange range=NSMakeRange(i,j-i);
        // Token IDs overlap style flags. Use the projected label as-is, never
        // act on a link, or recover a destination from the original note.
        if(f==4354){ // Blood's slide-only NODE | MARK, never inferred from the title.
            [line addAttributes:@{NSForegroundColorAttributeName:DetailInk(),NSStrikethroughStyleAttributeName:@1} range:range];
            continue;
        }
        unsigned policy=blood_ios_interaction(f);
        if(policy){
            [line addAttribute:NSForegroundColorAttributeName value:muted || policy==2?DetailInk():AccentInk() range:range];
            if(policy==2 || (f&7)==3){
                [line addAttribute:NSBackgroundColorAttributeName value:policy==2?UIColor.tertiarySystemFillColor:[AccentInk() colorWithAlphaComponent:.12] range:range];
                [line addAttribute:@"InlineStyle" value:@16 range:range];
            }
            continue;
        }
        if(f&32)[line addAttribute:NSFontAttributeName value:[UIFont fontWithName:@"GeistMono-Regular" size:font.pointSize*.93]?:font range:range];
        else if(f&1)[line addAttribute:NSFontAttributeName value:bold range:range];
        if(f&2)[line addAttribute:NSObliquenessAttributeName value:@.18 range:range];
        if(f&(4|64))[line addAttribute:NSUnderlineStyleAttributeName value:@(NSUnderlineStyleSingle) range:range];
        if(f&8)[line addAttribute:NSStrikethroughStyleAttributeName value:@(NSUnderlineStyleSingle) range:range];
        uint32_t tag=f&8192?_tagColors[[text substringWithRange:range].lowercaseString].unsignedIntValue:0;
        if(f&(16|32|8192)){
            UIColor *fill=f&16?Palette(blood_ios_highlight(f,true),blood_ios_highlight(f,false)):f&8192?Palette(blood_ios_fill(tag,true),blood_ios_fill(tag,false)):UIColor.tertiarySystemFillColor;
            [line addAttribute:NSBackgroundColorAttributeName value:fill range:range];
            [line addAttribute:@"InlineStyle" value:@(f) range:range];
        }
        if(f&8192 || f&16 || (!muted && f&(64|32768))){
            UIColor *ink=f&8192?TagInk(tag):f&16?Palette(blood_ios_ink(f,true),blood_ios_ink(f,false)):f&64?AccentInk():DetailInk();
            [line addAttribute:NSForegroundColorAttributeName value:ink range:range];
        }
    }
    // Reserve space only at the painted edges, not between the differently
    // weighted letters inside a highlight. Keep visible and spoken text equal.
    [line enumerateAttribute:@"InlineStyle" inRange:NSMakeRange(0,line.length) options:0 usingBlock:^(NSNumber *value,NSRange range,BOOL *stop){
        if(!value)return;
        CGFloat pad=blood_ios_inset(value.unsignedIntValue,ReadingFont().pointSize)+1;
        NSUInteger start=range.location,end=NSMaxRange(range);
        if(start && [text characterAtIndex:start-1]!='\n' && ![line attribute:@"InlineStyle" atIndex:start-1 effectiveRange:nil])
            [line addAttribute:NSKernAttributeName value:@(pad) range:[text rangeOfComposedCharacterSequenceAtIndex:start-1]];
        if((value.unsignedIntValue&8192) || (end<text.length && ![line attribute:@"InlineStyle" atIndex:end effectiveRange:nil]))
            [line addAttribute:NSKernAttributeName value:@(pad) range:[text rangeOfComposedCharacterSequenceAtIndex:end-1]];
    }];
    if(done)[line addAttribute:NSStrikethroughStyleAttributeName value:@(NSUnderlineStyleSingle) range:NSMakeRange(0,text.length)];
    NSString *creator=nil;
    if(_sourceIcon && [self enabled:@"Source icons"]){
        UIImage *image=_sourceIcon(key,&creator);
        if(image){
            NSTextAttachment *icon=[NSTextAttachment new];icon.image=image;
            CGFloat side=MIN(28,font.pointSize*.82);
            CGSize size=image.size;
            CGFloat scale=MIN(side/size.height,side*1.35/size.width);
            icon.bounds=CGRectMake(0,(font.capHeight-size.height*scale)/2,size.width*scale,size.height*scale);
            NSAttributedString *prefix=[[NSAttributedString alloc] initWithString:@"\uFFFC\u00a0" attributes:@{NSFontAttributeName:font}];
            [line insertAttributedString:prefix atIndex:0];
            [line addAttribute:NSAttachmentAttributeName value:icon range:NSMakeRange(0,1)];
        }
    }
    uint32_t places=_ordinals && [self enabled:@"Mirror counts"]?blood_ios_occurrences(_book,key):0;
    if(places>1){
        UIFont *small=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
        NSTextAttachment *mark=[NSTextAttachment new];
        mark.image=[[UIImage systemImageNamed:@"square.on.square" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:small.pointSize]] imageWithTintColor:DetailInk() renderingMode:UIImageRenderingModeAlwaysOriginal];
        NSMutableAttributedString *badge=[[NSMutableAttributedString alloc] initWithString:[NSString stringWithFormat:@"\u00a0\u00a0\uFFFC\u00a0%u",places] attributes:@{NSFontAttributeName:small,NSForegroundColorAttributeName:DetailInk()}];
        [badge addAttribute:NSAttachmentAttributeName value:mark range:NSMakeRange(2,1)];[line appendAttributedString:badge];
    }
    cell.body.attributedText=line;cell.isAccessibilityElement=YES;
    cell.accessibilityTraits=title?UIAccessibilityTraitHeader:zoom?UIAccessibilityTraitButton:UIAccessibilityTraitStaticText;
    cell.accessibilityHint=zoom?@"Zoom in to present this branch":nil;
    cell.accessibilityLabel=ordinal?[NSString stringWithFormat:@"%@ %@",marker,text]:text;
    cell.accessibilityValue=done?@"Completed":task?@"Incomplete task":nil;
    if(creator)cell.accessibilityLabel=[cell.accessibilityLabel stringByAppendingFormat:@", %@",creator];
    if(places>1)cell.accessibilityLabel=[cell.accessibilityLabel stringByAppendingFormat:@", %u places",places];
    return cell;
}
@end
