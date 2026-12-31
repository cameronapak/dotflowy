// Import after SheetAction. A nil key keeps the pilot draft in this process only.
static NSDictionary *QuickAddSessionDraft;

static NSString *PhysicalID(uint64_t book,uint32_t key){
    uint8_t idBytes[65536];
    uint32_t n=blood_ios_physical_id(book,key,idBytes,sizeof idBytes);
    return n && n<=sizeof idBytes?[[NSString alloc] initWithBytes:idBytes length:n encoding:NSUTF8StringEncoding]:nil;
}

// Keep both the capture and its destination readable, even for a long paste.
static NSString *QuickAddPreview(NSString *text, NSUInteger limit) {
    NSString *line = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    NSRange end = [line rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet];
    if (end.location != NSNotFound) line = [line substringToIndex:end.location];
    if (line.length <= limit) return line;
    NSRange prefix = [line rangeOfComposedCharacterSequencesForRange:NSMakeRange(0,limit)];
    if (NSMaxRange(prefix) == line.length) return line;
    return [[line substringWithRange:prefix] stringByAppendingString:@"…"];
}

@interface QuickAddSheet : UIViewController <UITextViewDelegate, UISheetPresentationControllerDelegate>
@property(nonatomic,copy) NSString *draftKey;
@property(nonatomic,copy) NSString *(^titleFor)(uint64_t);
@property(nonatomic,copy) UIViewController *(^picker)(void (^choose)(uint64_t));
@property(nonatomic,copy) BOOL (^save)(uint64_t, NSString *);
@property(nonatomic) uint64_t initialParent, account;
@property(nonatomic) BOOL single;
@property(nonatomic,copy) void (^closed)(void);
@end

@implementation QuickAddSheet {
    UITextView *draft;
    UILabel *placeholder, *notice;
    UIButton *destination, *another;
    uint64_t parentKey;
    NSDictionary *checkpoint;
    NSString *committedText, *lastSaved;
    BOOL capturing;
}

- (BOOL)hasText {
    return [draft.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length != 0;
}

- (void)keepDraft {
    // Backgrounding can interrupt composition. Keep the last committed text,
    // not a partial conversion or an old draft that the writer deleted.
    if (!draft.markedTextRange) committedText = draft.text.copy;
    NSDictionary *value = nil;
    if ([committedText stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length){
        NSString *identity=self.account && parentKey && parentKey<TodayDestination ? PhysicalID(self.account,(uint32_t)parentKey) : nil;
        value = @{@"text":committedText, @"parent":@(parentKey), @"identity":identity?:@"", @"recovered":checkpoint[@"recovered"]?:@NO};
    }
    if (checkpoint == value || [checkpoint isEqual:value]) return;
    checkpoint = value;
    if (!self.draftKey.length) QuickAddSessionDraft = value;
    else if (value) [NSUserDefaults.standardUserDefaults setObject:value forKey:self.draftKey];
    else [NSUserDefaults.standardUserDefaults removeObjectForKey:self.draftKey];
}

- (void)backgrounded:(NSNotification *)note {
    [self keepDraft];
}

- (void)keepAndClose {
    if (![self ready]) return;
    [self keepDraft];
    [self.navigationController dismissViewControllerAnimated:YES completion:nil];
}

- (void)textViewDidEndEditing:(UITextView *)view {
    [self keepDraft];
}

- (void)showNotice:(NSString *)message {
    notice.text = message ?: lastSaved;
    notice.hidden = !notice.text.length;
    notice.textColor = message ? WarningInk() : DetailInk();
    notice.numberOfLines = 0;
    if (message) UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,message);
}

- (BOOL)ready {
    if (capturing || self.navigationController.topViewController != self) return NO;
    if (!draft.markedTextRange) return YES;
    [self showNotice:@"Finish composing your text first."];
    return NO;
}

- (BOOL)presentationControllerShouldDismiss:(UIPresentationController *)controller {
    // UIKit may ask repeatedly during a drag, even if the user cancels it.
    // Commit only on a real attempt, when failure can still keep the sheet up.
    return self.navigationController.topViewController == self && !capturing && !draft.markedTextRange && ![self hasText];
}
- (void)presentationControllerDidAttemptToDismiss:(UIPresentationController *)controller {
    if (self.navigationController.topViewController != self) {
        [self.navigationController popToViewController:self animated:YES];
        return;
    }
    [self captureAndClose:YES];
}
- (void)viewWillDisappear:(BOOL)animated {
    // A push or programmatic teardown is not a request to add a bullet.
    [self keepDraft];
    [super viewWillDisappear:animated];
}
- (void)viewDidDisappear:(BOOL)animated {
    [super viewDidDisappear:animated];
    if (self.navigationController.topViewController == self && self.closed) self.closed();
}

- (NSString *)refreshDestination {
    NSString *name = self.titleFor(parentKey);
    if (name) {
        name = QuickAddPreview(name,80);
        if (!name.length) name = @"Untitled";
    }
    CGFloat size = [UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline compatibleWithTraitCollection:self.traitCollection].pointSize;
    NSMutableAttributedString *label = [[NSMutableAttributedString alloc] initWithString:name ? @"Add to " : @""
        attributes:@{NSFontAttributeName:[UIFont systemFontOfSize:size], NSForegroundColorAttributeName:DetailInk()}];
    [label appendAttributedString:[[NSAttributedString alloc] initWithString:name ?: @"Choose destination"
        attributes:@{NSFontAttributeName:[UIFont systemFontOfSize:size weight:UIFontWeightMedium], NSForegroundColorAttributeName:UIColor.labelColor}]];
    UIButtonConfiguration *config = destination.configuration;
    config.attributedTitle = label;
    destination.configuration = config;
    BOOL large=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    UIButtonConfiguration *next=another.configuration;
    next.title=large?@"Save & new":@"Save & add another";
    next.image=large?nil:[UIImage systemImageNamed:@"plus"];
    another.configuration=next;
    placeholder.text=large?@"New note…":@"Capture a thought…";
    destination.accessibilityLabel = name ? [@"Add to " stringByAppendingString:name] : label.string;
    if (!name) {
        [self showNotice:!parentKey?@"Choose the note to add this under.":parentKey>=TodayDestination?@"Daily notes are off. Choose another destination or turn them back on.":@"That destination is gone. Choose another above."];
        another.hidden=YES;
    }
    return name;
}

- (void)pickDestination {
    if (![self ready]) return;
    __weak QuickAddSheet *owner = self;
    UIViewController *list = self.picker(^(uint64_t key){
        QuickAddSheet *sheet = owner;
        if (!sheet || sheet.navigationController.topViewController == sheet) return;
        sheet->parentKey = key;
        [sheet keepDraft];
        [sheet showNotice:nil];
        [sheet.navigationController popToViewController:sheet animated:YES];
    });
    if (!list) { [self showNotice:@"Couldn’t open destinations. Try again."]; return; }
    UISheetPresentationController *panel = self.navigationController.sheetPresentationController;
    [panel animateChanges:^{
        panel.detents = @[panel.detents.firstObject,UISheetPresentationControllerDetent.largeDetent];
        panel.selectedDetentIdentifier = UISheetPresentationControllerDetentIdentifierLarge;
    }];
    [self.navigationController pushViewController:list animated:YES];
}

- (void)captureAndClose:(BOOL)finish {
    if (![self ready]) return;
    if (![self hasText]) {
        if (finish) [self.navigationController dismissViewControllerAnimated:YES completion:nil];
        return;
    }
    capturing = YES;
    NSString *text = draft.text.copy;
    NSString *name = [self refreshDestination];
    if (!name || text.length>16384 || !self.save(parentKey,text)) {
        capturing = NO;
        [self keepDraft];
        if (name) [self showNotice:text.length>16384 ? @"This note is too long. Split it into smaller notes." : @"Couldn’t save on this device. Try again or keep the draft."];
        another.hidden = YES;
        [draft becomeFirstResponder];
        return;
    }
    NSDictionary *typing = draft.typingAttributes;
    draft.text = @"";
    draft.typingAttributes = typing;
    [draft.undoManager removeAllActions];
    [self textViewDidChange:draft];
    if (finish) {
        [self.navigationController dismissViewControllerAnimated:YES completion:nil];
        return;
    }
    parentKey = self.initialParent;
    lastSaved = [NSString stringWithFormat:@"Saved “%@” to %@",QuickAddPreview(text,28),QuickAddPreview(name,22)];
    [self showNotice:nil];
    [[[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleLight] impactOccurred];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,lastSaved);
    [self refreshDestination];
    capturing = NO;
    [draft becomeFirstResponder];
}

- (BOOL)textView:(UITextView *)view shouldChangeTextInRange:(NSRange)range replacementText:(NSString *)text {
    // A multiline paste is one replacement, not a sequence of Return presses.
    if (view.markedTextRange || ![text isEqualToString:@"\n"]) return YES;
    [self captureAndClose:YES];
    return NO;
}

- (void)textViewDidChange:(UITextView *)view {
    placeholder.hidden = view.text.length != 0;
    another.enabled = [self hasText];
    self.navigationItem.leftBarButtonItem.title = another.enabled ? @"Keep draft" : @"Close";
    another.hidden = self.single;
    if (!view.markedTextRange) {
        [self keepDraft];
        if (!another.enabled) lastSaved=nil;
    }
    [self showNotice:nil];
}

- (void)viewDidLoad {
    [super viewDidLoad];
    checkpoint = self.draftKey.length ? [NSUserDefaults.standardUserDefaults dictionaryForKey:self.draftKey] : QuickAddSessionDraft;
    BOOL recovered=[checkpoint[@"recovered"] boolValue];
    if(recovered)self.single=YES;
    self.title = recovered?@"New bullet":@"Quick add";
    self.navigationItem.backButtonDisplayMode = UINavigationItemBackButtonDisplayModeMinimal;
    self.view.backgroundColor = UIColor.secondarySystemGroupedBackgroundColor;
    __weak QuickAddSheet *owner = self;
    UIAction *save = [UIAction actionWithTitle:recovered?@"Add bullet":@"Done" image:nil identifier:nil handler:^(UIAction *action){ [owner captureAndClose:YES]; }];
    UIBarButtonItem *done = [[UIBarButtonItem alloc] initWithPrimaryAction:save];
    if (@available(iOS 26.0,*)) done.style = UIBarButtonItemStyleProminent;
    else done.style = UIBarButtonItemStyleDone;
    done.tintColor = InlineRGB(0x075eb8);
    self.navigationItem.rightBarButtonItem = done;
    UIBarButtonItem *minimize=[[UIBarButtonItem alloc] initWithTitle:@"Close" style:UIBarButtonItemStylePlain target:self action:@selector(keepAndClose)];
    self.navigationItem.leftBarButtonItem=minimize;

    UIButtonConfiguration *config = UIButtonConfiguration.plainButtonConfiguration;
    config.baseForegroundColor = UIColor.labelColor;
    config.titleLineBreakMode = NSLineBreakByTruncatingTail;
    config.image = [UIImage systemImageNamed:@"chevron.down" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:12]];
    config.imagePlacement = NSDirectionalRectEdgeTrailing;
    config.imagePadding = 6;
    config.contentInsets = NSDirectionalEdgeInsetsZero;
    destination = [UIButton buttonWithConfiguration:config primaryAction:[UIAction actionWithHandler:^(UIAction *a){ [owner pickDestination]; }]];
    destination.titleLabel.numberOfLines = 2;
    destination.contentHorizontalAlignment = UIControlContentHorizontalAlignmentLeading;
    [destination setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [destination.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;

    parentKey = checkpoint[@"parent"] ? [checkpoint[@"parent"] unsignedLongLongValue] : self.initialParent;
    // Undo and a new insertion can reuse a numeric slot. Never redirect a
    // retained draft to the row that happened to replace its destination.
    if(self.account && checkpoint && parentKey && parentKey<TodayDestination && ![PhysicalID(self.account,(uint32_t)parentKey) isEqual:checkpoint[@"identity"]])parentKey=UINT32_MAX;
    draft = [UITextView new];
    draft.backgroundColor = UIColor.clearColor;
    draft.accessibilityLabel = @"Quick add";
    draft.returnKeyType = UIReturnKeyDone;
    draft.textContainer.lineFragmentPadding = 0;
    draft.textContainerInset = UIEdgeInsetsMake(12,0,12,0);
    draft.smartQuotesType = UITextSmartQuotesTypeNo;
    draft.smartDashesType = UITextSmartDashesTypeNo;
    draft.smartInsertDeleteType = UITextSmartInsertDeleteTypeNo;
    CGFloat base=[NSUserDefaults.standardUserDefaults integerForKey:@"ReadingSize"]==19?19:17;
    UIFont *font = [UIFont fontWithName:@"Geist-Regular" size:base] ?: [UIFont systemFontOfSize:base];
    font = [UIFontMetrics.defaultMetrics scaledFontForFont:font];
    NSMutableParagraphStyle *paragraph = [NSMutableParagraphStyle new];
    paragraph.minimumLineHeight = font.pointSize * 1.5;
    NSDictionary *attributes = @{NSFontAttributeName:font, NSForegroundColorAttributeName:UIColor.labelColor, NSParagraphStyleAttributeName:paragraph};
    draft.attributedText = [[NSAttributedString alloc] initWithString:checkpoint[@"text"] ?: @"" attributes:attributes];
    draft.adjustsFontForContentSizeCategory = YES;
    draft.selectedRange = NSMakeRange(draft.text.length,0);
    draft.typingAttributes = attributes;
    draft.delegate = self;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(backgrounded:) name:UIApplicationWillResignActiveNotification object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(backgrounded:) name:UIApplicationDidEnterBackgroundNotification object:nil];

    placeholder = [UILabel new];
    placeholder.numberOfLines = 0;
    placeholder.textColor = DetailInk();
    placeholder.font = font;
    placeholder.adjustsFontForContentSizeCategory = YES;
    placeholder.isAccessibilityElement = NO;
    placeholder.translatesAutoresizingMaskIntoConstraints = NO;
    [draft addSubview:placeholder];

    notice = [UILabel new];
    notice.maximumContentSizeCategory = UIContentSizeCategoryAccessibilityLarge;
    notice.font = [UIFont preferredFontForTextStyle:UIFontTextStyleFootnote compatibleWithTraitCollection:notice.traitCollection];
    notice.adjustsFontForContentSizeCategory = YES;
    UIButtonConfiguration *secondary = UIButtonConfiguration.grayButtonConfiguration;
    if (@available(iOS 26.0,*)) secondary = UIButtonConfiguration.glassButtonConfiguration;
    secondary.titleLineBreakMode = NSLineBreakByWordWrapping;
    secondary.titleAlignment = UIButtonConfigurationTitleAlignmentCenter;
    secondary.imagePadding = 6;
    another = [UIButton buttonWithConfiguration:secondary primaryAction:[UIAction actionWithHandler:^(UIAction *a){ [owner captureAndClose:NO]; }]];
    another.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityLarge;
    another.accessibilityLabel=@"Save & add another";
    [another.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;
    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[destination,draft,notice,another]];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 8;
    [stack setCustomSpacing:0 afterView:destination];
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:stack];
    UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [stack.topAnchor constraintEqualToAnchor:safe.topAnchor],
        [stack.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16],
        [stack.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],
        [stack.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor constant:-8],
        [placeholder.leadingAnchor constraintEqualToAnchor:draft.frameLayoutGuide.leadingAnchor],
        [placeholder.trailingAnchor constraintLessThanOrEqualToAnchor:draft.frameLayoutGuide.trailingAnchor],
        [placeholder.topAnchor constraintEqualToAnchor:draft.frameLayoutGuide.topAnchor constant:14 + (paragraph.minimumLineHeight-font.lineHeight)/2]
    ]];
    if(checkpoint)lastSaved=recovered?@"Adds a separate bullet on this iPhone. Sync it when you’re ready.":@"Resumed draft · Not yet in your outline";
    [self registerForTraitChanges:@[UITraitPreferredContentSizeCategory.class] withHandler:^(__kindof QuickAddSheet *sheet,UITraitCollection *old){
        [sheet refreshDestination];
        [sheet.navigationController.sheetPresentationController invalidateDetents];
    }];
    [self textViewDidChange:draft];
}

- (void)viewWillAppear:(BOOL)animated {
    [super viewWillAppear:animated];
    UISheetPresentationController *panel = self.navigationController.sheetPresentationController;
    if (panel.detents.count>1)
        [panel animateChanges:^{ panel.detents = @[panel.detents.firstObject]; panel.selectedDetentIdentifier = @"quick-add"; }];
    [self refreshDestination];
}
- (void)viewIsAppearing:(BOOL)animated {
    [super viewIsAppearing:animated];
    [draft becomeFirstResponder];
}
@end

static UINavigationController *QuickAdd(NSString *draftKey, uint64_t initialParent, uint64_t account, NSString *(^titleFor)(uint64_t),
                                      UIViewController *(^picker)(void (^choose)(uint64_t)), BOOL (^save)(uint64_t,NSString *), void (^closed)(void)) {
    QuickAddSheet *sheet = [QuickAddSheet new];
    sheet.initialParent = initialParent;
    sheet.account = account;
    sheet.closed = closed;
    sheet.draftKey = draftKey;
    sheet.titleFor = titleFor;
    sheet.picker = picker;
    sheet.save = save;
    UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:sheet];
    nav.modalPresentationStyle = UIModalPresentationPageSheet;
    nav.sheetPresentationController.delegate = sheet;
    UISheetPresentationControllerDetent *compact = [UISheetPresentationControllerDetent customDetentWithIdentifier:@"quick-add"
        resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> context){
            if(UIContentSizeCategoryIsAccessibilityCategory(context.containerTraitCollection.preferredContentSizeCategory))return context.maximumDetentValue;
            CGFloat height = 204 + 4 * [UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight;
            return MIN(height,context.maximumDetentValue);
        }];
    nav.sheetPresentationController.detents = @[compact];
    nav.sheetPresentationController.selectedDetentIdentifier = @"quick-add";
    nav.sheetPresentationController.prefersScrollingExpandsWhenScrolledToEdge = NO;
    nav.sheetPresentationController.prefersGrabberVisible = YES;
    nav.sheetPresentationController.preferredCornerRadius = 28;
    return nav;
}
