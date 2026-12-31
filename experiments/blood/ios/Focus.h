#import <UserNotifications/UserNotifications.h>
#import <AVFoundation/AVFoundation.h>

static NSArray<NSString *> *FocusSounds(void) {return @[@"Off",@"Rain",@"Brown noise",@"Clock tick"];}
static BOOL FocusCues(void){return ![NSUserDefaults.standardUserDefaults boolForKey:@"MuteFocusCues"];}
static NSArray *FocusTiming(void){
    NSArray *values=[NSUserDefaults.standardUserDefaults arrayForKey:@"FocusTiming"];
    if(values.count!=6)return @[@25,@25,@5,@15,@4,@NO];
    for(int i=0;i<6;i++){
        id n=values[i];
        if(![n isKindOfClass:NSNumber.class] || [n doubleValue]!=[n integerValue] || [n integerValue]<(i==5?0:1) || [n integerValue]>(i==0?1440:i==4?12:i==5?1:240))return @[@25,@25,@5,@15,@4,@NO];
    }
    return values;
}

// Playback is an explicit choice for this session. Never start it just because
// a saved clock was restored, a call ended or headphones were disconnected.
@interface FocusAudio : NSObject
@property(nonatomic) NSInteger selection;
@property(nonatomic) float gain;
@property(nonatomic) BOOL working;
@end
@implementation FocusAudio {
    AVAudioPlayer *player;
}
- (instancetype)init {
    if((self=[super init])){
        _gain=[NSUserDefaults.standardUserDefaults objectForKey:@"FocusVolume"]?[NSUserDefaults.standardUserDefaults floatForKey:@"FocusVolume"]:0.5;
        for(NSString *event in @[AVAudioSessionInterruptionNotification,AVAudioSessionRouteChangeNotification,UIApplicationDidEnterBackgroundNotification])
            [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(interrupted:) name:event object:nil];
    }
    return self;
}
- (void)interrupted:(NSNotification *)n {
    if([n.name isEqual:AVAudioSessionRouteChangeNotification] && [n.userInfo[AVAudioSessionRouteChangeReasonKey] integerValue]!=AVAudioSessionRouteChangeReasonOldDeviceUnavailable)return;
    dispatch_async(dispatch_get_main_queue(),^{self.selection=0;});
}
- (void)setSelection:(NSInteger)value {
    if(value==_selection)return;
    [player stop];player=nil;_selection=value;
    if(_working)[self play];
}
- (void)setGain:(float)value {
    _gain=value;player.volume=value;
    [NSUserDefaults.standardUserDefaults setFloat:value forKey:@"FocusVolume"];
}
- (void)setWorking:(BOOL)value {
    if(value==_working)return;
    _working=value;
    if(value)[self play];else [player pause];
}
- (void)play {
    if(!_selection)return;
    if(!player){
        NSString *name=@[@"",@"rain",@"brown",@"tick"][_selection];
        NSURL *url=[NSBundle.mainBundle URLForResource:name withExtension:@"wav"];
        if(url && [AVAudioSession.sharedInstance setCategory:AVAudioSessionCategoryAmbient error:nil])
            player=[[AVAudioPlayer alloc] initWithContentsOfURL:url error:nil];
        player.numberOfLoops=-1;player.volume=_gain;
    }
    if(![player play]){
        _selection=0;player=nil;
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Sound unavailable");
    }
}
@end

@interface FocusSoundPanel : UITableViewController
@property(nonatomic,strong) FocusAudio *audio;
@end
@implementation FocusSoundPanel
- (void)viewDidLoad {
    [super viewDidLoad];self.title=@"Focus sound";
    self.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:self action:@selector(close)];
}
- (void)close {[self dismissViewControllerAnimated:YES completion:nil];}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {return 2;}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {return section?1:FocusSounds().count;}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    return section?@"Locking your phone or switching apps turns sound off. The timer keeps running. Choose a sound again when you return.":nil;
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)path {
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleDefault reuseIdentifier:nil];
    if(!path.section){
        cell.textLabel.text=FocusSounds()[path.row];
        if(path.row==self.audio.selection)cell.accessoryType=UITableViewCellAccessoryCheckmark;
    }else{
        UISlider *volume=[UISlider new];volume.accessibilityLabel=@"Focus sound volume";
        volume.value=self.audio.gain;volume.translatesAutoresizingMaskIntoConstraints=NO;
        volume.minimumValueImage=[UIImage systemImageNamed:@"speaker.fill"];
        volume.maximumValueImage=[UIImage systemImageNamed:@"speaker.wave.3.fill"];
        [volume addTarget:self action:@selector(adjust:) forControlEvents:UIControlEventValueChanged];
        [cell.contentView addSubview:volume];cell.selectionStyle=UITableViewCellSelectionStyleNone;
        UILayoutGuide *g=cell.contentView.layoutMarginsGuide;
        [NSLayoutConstraint activateConstraints:@[[volume.leadingAnchor constraintEqualToAnchor:g.leadingAnchor],[volume.trailingAnchor constraintEqualToAnchor:g.trailingAnchor],[volume.topAnchor constraintEqualToAnchor:g.topAnchor],[volume.bottomAnchor constraintEqualToAnchor:g.bottomAnchor]]];
    }
    return cell;
}
- (void)adjust:(UISlider *)slider {self.audio.gain=slider.value;}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];if(path.section)return;
    self.audio.selection=path.row;
    [tableView reloadData];
    if(path.row && !self.audio.selection){
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:@"Sound unavailable" message:@"Your timer is still running." preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
        [self presentViewController:alert animated:YES completion:nil];
    }
}
@end

// Schedule both boundaries before suspension. Ask Blood when the break ends
// instead of reimplementing its long-break rule in the notification adapter.
static void UpdateFocusAlerts(NSString *book, const uint32_t *clock, uint32_t minutes) {
    UNUserNotificationCenter *center=UNUserNotificationCenter.currentNotificationCenter;
    NSArray *ids=@[[book stringByAppendingString:@".work"],[book stringByAppendingString:@".break"]];
    [center removePendingNotificationRequestsWithIdentifiers:ids];
    if(clock[2] || ![NSUserDefaults.standardUserDefaults boolForKey:@"FocusAlerts"])return;
    uint32_t next[11];memcpy(next,clock,sizeof next);
    for(int i=0;i<2;i++){
        if(next[0]!=i+1)continue;
        NSTimeInterval wait=next[1]-NSDate.date.timeIntervalSince1970;
        if(wait>0){
            UNMutableNotificationContent *content=[UNMutableNotificationContent new];
            content.title=i?@"Break over":@"Time is up";
            content.body=i?@"Start your next round when you’re ready.":next[4]?@"Time for a break.":@"Your focus timer is counting overtime.";
            if(FocusCues())content.sound=[UNNotificationSound soundNamed:i?@"ready.wav":@"attention.wav"];
            UNTimeIntervalNotificationTrigger *trigger=[UNTimeIntervalNotificationTrigger triggerWithTimeInterval:wait repeats:NO];
            [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:ids[i] content:content trigger:trigger] withCompletionHandler:nil];
        }
        if(!next[4])break;
        blood_ios_clock(next,11,0,next[1],minutes);
    }
}

// UIKit picks a schedule. Blood advances the clock, including after suspension.
@interface FocusPicker : UITableViewController
@property(nonatomic,copy) NSString *subject;
@property(nonatomic,copy) void (^saveDefaults)(void);
@property(nonatomic,copy) void (^start)(BOOL,NSArray<NSNumber *> *,NSInteger);
@end

@implementation FocusPicker {
    UISegmentedControl *mode,*presets;
    NSMutableArray<UITextField *> *fields;
    UIButton *startButton,*sound;
    UISwitch *alerts;
    UILabel *hint,*validation;
    NSMutableArray<UILabel *> *issues;
    UIBarButtonItem *keyboardStart,*feedback;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.title=self.saveDefaults?@"Focus settings":@"Focus";
    if(!self.saveDefaults)self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel target:self action:@selector(cancel)];
    NSArray *saved=FocusTiming();
    alerts=[UISwitch new];alerts.accessibilityLabel=@"Notify when time is up";
    alerts.on=[NSUserDefaults.standardUserDefaults boolForKey:@"FocusAlerts"];
    if(self.saveDefaults){
        self.tableView.backgroundColor=UIColor.systemGroupedBackgroundColor;
        self.navigationController.view.backgroundColor=UIColor.systemGroupedBackgroundColor;
        alerts.on=FocusCues();alerts.accessibilityLabel=@"Timer sounds";
        [alerts addTarget:self action:@selector(saveSounds) forControlEvents:UIControlEventValueChanged];
        issues=[NSMutableArray array];
    }
    else [alerts addTarget:self action:@selector(toggleAlerts) forControlEvents:UIControlEventValueChanged];
    if(!self.saveDefaults && alerts.on)[UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings){
        if(settings.authorizationStatus==UNAuthorizationStatusDenied)dispatch_async(dispatch_get_main_queue(),^{self->alerts.on=NO;});
    }];
    mode=[[UISegmentedControl alloc] initWithItems:@[@"Timer",@"Pomodoro"]];
    mode.selectedSegmentIndex=self.saveDefaults || [saved[5] boolValue];
    [mode addTarget:self action:@selector(switchMode) forControlEvents:UIControlEventValueChanged];
    presets=[[UISegmentedControl alloc] initWithItems:@[@"15 min",@"25 min",@"45 min",@"60 min"]];
    [mode setTitleTextAttributes:@{NSFontAttributeName:[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:15] maximumPointSize:20]} forState:UIControlStateNormal];
    [presets setTitleTextAttributes:@{NSFontAttributeName:[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:14] maximumPointSize:16]} forState:UIControlStateNormal];
    [presets addTarget:self action:@selector(preset) forControlEvents:UIControlEventValueChanged];
    UIToolbar *bar=[UIToolbar new];[bar sizeToFit];
    validation=[UILabel new];validation.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    validation.textColor=WarningInk();
    keyboardStart=[[UIBarButtonItem alloc] initWithTitle:@"Start" style:UIBarButtonItemStylePlain target:self action:@selector(begin)];
    feedback=[[UIBarButtonItem alloc] initWithCustomView:validation];
    bar.items=@[[[UIBarButtonItem alloc] initWithTitle:@"Done" style:UIBarButtonItemStylePlain target:self action:@selector(done)], [UIBarButtonItem flexibleSpaceItem], feedback, [UIBarButtonItem flexibleSpaceItem],keyboardStart];
    if(self.saveDefaults)bar.items=@[[UIBarButtonItem flexibleSpaceItem],bar.items.firstObject];
    fields=[NSMutableArray array];
    for(NSInteger i=0;i<5;i++){
        UITextField *input=[[UITextField alloc] initWithFrame:CGRectMake(0,0,116,44)];
        input.keyboardType=UIKeyboardTypeNumberPad;input.textAlignment=NSTextAlignmentRight;
        input.accessibilityLabel=@[@"Minutes",@"Focus minutes",@"Short break minutes",@"Long break minutes",@"Rounds before a long break"][i];
        input.text=[saved[i] stringValue];input.adjustsFontForContentSizeCategory=YES;
        input.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];input.textColor=self.view.tintColor;
        [input addTarget:self action:@selector(update) forControlEvents:UIControlEventEditingChanged];
        [input addTarget:self action:@selector(selectValue:) forControlEvents:UIControlEventEditingDidBegin];
        [input addTarget:self action:self.saveDefaults?@selector(saveField:):@selector(showFooter) forControlEvents:UIControlEventEditingDidEnd];
        if(self.saveDefaults){
            UILabel *issue=[UILabel new];issue.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
            issue.numberOfLines=0;issue.textColor=WarningInk();issue.hidden=YES;issue.adjustsFontForContentSizeCategory=YES;
            [issues addObject:issue];
        }
        input.adjustsFontSizeToFitWidth=YES;input.minimumFontSize=16;
        if(i){
            UILabel *unit=[UILabel new];unit.font=[UIFont preferredFontForTextStyle:UIFontTextStyleCallout];unit.textColor=DetailInk();unit.adjustsFontForContentSizeCategory=YES;
            unit.text=i==4?@" rounds":@" min";[unit sizeToFit];
            input.rightView=unit;input.rightViewMode=UITextFieldViewModeAlways;
        }
        input.inputAccessoryView=bar;
        [fields addObject:input];
    }
    __weak FocusPicker *owner=self;
    sound=[UIButton buttonWithConfiguration:UIButtonConfiguration.plainButtonConfiguration primaryAction:nil];
    NSMutableArray *options=[NSMutableArray array];
    for(NSString *name in FocusSounds()){
        UIAction *option=[UIAction actionWithTitle:name image:nil identifier:nil handler:^(UIAction *a){}];
        if(!options.count)option.state=UIMenuElementStateOn;
        [options addObject:option];
    }
    sound.menu=[UIMenu menuWithChildren:options];sound.showsMenuAsPrimaryAction=YES;sound.changesSelectionAsPrimaryAction=YES;
    sound.accessibilityLabel=@"Focus sound";
    sound.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraLarge;
    sound.contentHorizontalAlignment=UIControlContentHorizontalAlignmentTrailing;
    sound.frame=CGRectMake(0,0,170,44);
    startButton=SheetAction(@"Start focus",nil,YES,^{[owner begin];});
    startButton.hidden=self.saveDefaults!=nil;
    hint=[UILabel new];hint.numberOfLines=0;hint.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    hint.adjustsFontForContentSizeCategory=YES;hint.textAlignment=self.saveDefaults?NSTextAlignmentNatural:NSTextAlignmentCenter;
    UIStackView *footer=[[UIStackView alloc] initWithArrangedSubviews:@[hint,startButton]];
    footer.axis=UILayoutConstraintAxisVertical;footer.spacing=16;footer.layoutMarginsRelativeArrangement=YES;
    footer.directionalLayoutMargins=NSDirectionalEdgeInsetsMake(6,24,20,24);
    self.tableView.tableFooterView=footer;
    self.tableView.keyboardDismissMode=UIScrollViewKeyboardDismissModeInteractive;
    [self update];
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    UIView *foot=self.tableView.tableFooterView;
    CGFloat w=self.tableView.bounds.size.width;
    CGFloat h=ceil([foot systemLayoutSizeFittingSize:CGSizeMake(w,0) withHorizontalFittingPriority:UILayoutPriorityRequired verticalFittingPriority:UILayoutPriorityFittingSizeLevel].height);
    if(w!=foot.bounds.size.width||h!=foot.bounds.size.height){foot.frame=CGRectMake(0,0,w,h);self.tableView.tableFooterView=foot;}
}
- (void)cancel {[self dismissViewControllerAnimated:YES completion:nil];}
- (void)viewWillDisappear:(BOOL)animated {
    if(self.saveDefaults)[self done];
    [super viewWillDisappear:animated];
}
- (void)saveSounds {
    [NSUserDefaults.standardUserDefaults setBool:!alerts.on forKey:@"MuteFocusCues"];
    self.saveDefaults();
}
- (void)saveField:(UITextField *)field {
    NSUInteger i=[fields indexOfObject:field];
    NSMutableArray *values=FocusTiming().mutableCopy;
    if(issues[i].hidden){
        values[i]=@(field.text.integerValue);
        [NSUserDefaults.standardUserDefaults setObject:values forKey:@"FocusTiming"];
        self.saveDefaults();
    }else UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Previous value restored");
    field.text=[values[i] stringValue];[self update];
}
- (void)done {[self.view endEditing:YES];}
- (void)showFooter { [self hideOptions:NO]; }
- (void)hideOptions:(BOOL)hidden {
    self.tableView.tableFooterView.hidden=hidden;
    for(NSIndexPath *p in self.tableView.indexPathsForVisibleRows)if(p.section==2)[self.tableView cellForRowAtIndexPath:p].hidden=hidden;
}
- (void)selectValue:(UITextField *)sender {
    if(!self.saveDefaults)[self hideOptions:YES];
    dispatch_async(dispatch_get_main_queue(),^{[sender selectAll:nil];});
}
- (void)toggleAlerts {
    if(!alerts.on)return;
    alerts.enabled=NO;[self update];
    [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:UNAuthorizationOptionAlert|UNAuthorizationOptionSound completionHandler:^(BOOL granted,NSError *error){
        dispatch_async(dispatch_get_main_queue(),^{
            self->alerts.enabled=YES;self->alerts.on=granted;[self update];
            if(granted||!self.view.window)return;
            UIAlertController *notice=[UIAlertController alertControllerWithTitle:@"Notifications are off" message:@"You can still use Focus. To get alerts outside the app, allow notifications in Settings." preferredStyle:UIAlertControllerStyleAlert];
            [notice addAction:[UIAlertAction actionWithTitle:@"Not now" style:UIAlertActionStyleCancel handler:nil]];
            [notice addAction:[UIAlertAction actionWithTitle:@"Open Settings" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
                [UIApplication.sharedApplication openURL:[NSURL URLWithString:UIApplicationOpenNotificationSettingsURLString] options:@{} completionHandler:nil];
            }]];
            [self presentViewController:notice animated:YES completion:nil];
        });
    }];
}
- (CGFloat)preferredHeight { return (mode.selectedSegmentIndex?375:279)+(mode.selectedSegmentIndex?17:15)*[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight; }
- (void)switchMode {
    [self done];[self.tableView reloadData];[self update];
    UISheetPresentationController *sheet=self.navigationController.sheetPresentationController;
    [sheet animateChanges:^{[sheet invalidateDetents];}];
}
- (void)preset {
    [self done];fields[0].text=@[@"15",@"25",@"45",@"60"][presets.selectedSegmentIndex];[self update];
}
- (void)update {
    BOOL pomodoro=mode.selectedSegmentIndex==1;
    NSUInteger preset=[@[@"15",@"25",@"45",@"60"] indexOfObject:fields[0].text];
    presets.selectedSegmentIndex=preset==NSNotFound?UISegmentedControlNoSegment:(NSInteger)preset;
    NSString *problem=nil;validation.text=@"";
    UILabel *rounds=(UILabel *)fields[4].rightView;
    rounds.text=fields[4].text.integerValue==1?@" round":@" rounds";[rounds sizeToFit];
    for(int i=pomodoro?1:0;i<(pomodoro?5:1);i++){
        NSInteger max=i==0?1440:i==4?12:240;
        NSString *s=fields[i].text;
        BOOL invalid=s.integerValue<1||s.integerValue>max||[s rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"0123456789"].invertedSet].location!=NSNotFound;
        fields[i].textColor=invalid?WarningInk():AccentInk();
        if(self.saveDefaults && issues[i].hidden==invalid){
            UILabel *issue=issues[i];issue.hidden=!invalid;
            issue.text=[NSString stringWithFormat:@"Enter 1 to %ld %@.",(long)max,i==4?@"rounds":@"minutes"];
            [self.tableView performBatchUpdates:nil completion:nil];
            if(invalid){
                [self.tableView scrollToRowAtIndexPath:[NSIndexPath indexPathForRow:i-1 inSection:1] atScrollPosition:UITableViewScrollPositionNone animated:NO];
                UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,issue.text);
            }
        }
        if(invalid && (!problem||fields[i].isFirstResponder)){
            validation.text=[NSString stringWithFormat:@"Enter 1 to %ld",(long)max];
            problem=[NSString stringWithFormat:@"%@: enter 1 to %ld.",fields[i].accessibilityLabel,(long)max];
        }
    }
    [validation sizeToFit];feedback.hidden=!problem;keyboardStart.enabled=startButton.enabled=!problem&&alerts.enabled;
    hint.textColor=problem?WarningInk():DetailInk();
    hint.text=problem?:pomodoro?[NSString stringWithFormat:@"Long break after %@ %@. Start each new round when you’re ready.",fields[4].text,fields[4].text.integerValue==1?@"round":@"rounds"]:@"The timer keeps counting after time runs out.";
    if(self.saveDefaults){hint.textColor=DetailInk();hint.text=@"Times save as you go and apply to your next session on this iPhone.";}
    [self.view setNeedsLayout];
}
- (void)begin {
    [self done];[self update];if(!startButton.enabled)return;
    BOOL pomodoro=mode.selectedSegmentIndex==1;
    NSMutableArray *values=FocusTiming().mutableCopy;
    for(int i=pomodoro?1:0;i<(pomodoro?5:1);i++)values[i]=@(fields[i].text.integerValue);
    values[5]=@(pomodoro);
    [NSUserDefaults.standardUserDefaults setObject:values forKey:@"FocusTiming"];
    [NSUserDefaults.standardUserDefaults setBool:alerts.on forKey:@"FocusAlerts"];
    NSInteger choice=[FocusSounds() indexOfObject:sound.menu.selectedElements.firstObject.title?:@"Off"];
    [self dismissViewControllerAnimated:YES completion:^{self.start(pomodoro,values,choice==NSNotFound?0:choice);}];
}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {return 3;}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {return !section?!self.saveDefaults:section==2?(self.saveDefaults?1:2):mode.selectedSegmentIndex?4:2;}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    return self.saveDefaults && section==2?@"Chime at the end of each timer or break. Choose background audio when you start Focus.":nil;
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if(self.saveDefaults)return section==1?@"Pomodoro schedule":nil;
    if(section==2)return nil;
    return !section?self.subject:mode.selectedSegmentIndex?@"Schedule":@"Duration";
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)path {
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleDefault reuseIdentifier:nil];
    if(path.section==2 && self.saveDefaults){
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        line.text=alerts.accessibilityLabel;
        line.textProperties.numberOfLines=0;
        cell.contentConfiguration=line;cell.accessoryView=alerts;cell.selectionStyle=UITableViewCellSelectionStyleNone;
    }else if(path.section==2){
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        alerts.accessibilityLabel=mode.selectedSegmentIndex?@"Notify when focus or a break ends":@"Notify when time is up";
        line.text=path.row?alerts.accessibilityLabel:@"Sound";line.textProperties.numberOfLines=0;
        cell.contentConfiguration=line;cell.accessoryView=path.row?(UIView *)alerts:sound;cell.selectionStyle=UITableViewCellSelectionStyleNone;
        cell.hidden=tableView.tableFooterView.hidden;
    }else if(!path.section||(!mode.selectedSegmentIndex&&!path.row)){
        UISegmentedControl *strip=path.section?presets:mode;
        strip.translatesAutoresizingMaskIntoConstraints=NO;
        [cell.contentView addSubview:strip];cell.selectionStyle=UITableViewCellSelectionStyleNone;
        if(!path.section)cell.backgroundColor=UIColor.clearColor;
        CGFloat inset=path.section?8:0;
        [NSLayoutConstraint activateConstraints:@[[strip.leadingAnchor constraintEqualToAnchor:cell.contentView.leadingAnchor constant:inset],[strip.trailingAnchor constraintEqualToAnchor:cell.contentView.trailingAnchor constant:-inset],[strip.topAnchor constraintEqualToAnchor:cell.contentView.topAnchor constant:inset],[strip.bottomAnchor constraintEqualToAnchor:cell.contentView.bottomAnchor constant:-inset],[strip.heightAnchor constraintGreaterThanOrEqualToConstant:44]]];
    }else{
        NSInteger i=mode.selectedSegmentIndex?path.row+1:0;
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        line.text=@[@"Minutes",@"Focus",@"Short break",@"Long break",@"Long break after"][i];line.textProperties.numberOfLines=0;
        BOOL stack=UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
        UITextField *value=fields[i];[value.rightView sizeToFit];
        if(!self.saveDefaults && !stack){cell.contentConfiguration=line;cell.accessoryView=value;return cell;}
        UILabel *title=[UILabel new];title.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
        title.text=line.text;title.numberOfLines=0;title.adjustsFontForContentSizeCategory=YES;title.isAccessibilityElement=NO;
        value.textAlignment=NSTextAlignmentRight;
        UIStackView *pair=[[UIStackView alloc] initWithArrangedSubviews:@[title,value]];
        pair.axis=stack?UILayoutConstraintAxisVertical:UILayoutConstraintAxisHorizontal;pair.spacing=4;
        // Intrinsic text-field width can omit the unit view entirely at AX sizes.
        value.adjustsFontSizeToFitWidth=!stack;
        [value.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
        if(!stack)[value.widthAnchor constraintGreaterThanOrEqualToConstant:120].active=YES;
        UIStackView *row=[[UIStackView alloc] initWithArrangedSubviews:self.saveDefaults?@[pair,issues[i]]:@[pair]];
        row.axis=UILayoutConstraintAxisVertical;row.translatesAutoresizingMaskIntoConstraints=NO;
        [cell.contentView addSubview:row];UILayoutGuide *m=cell.contentView.layoutMarginsGuide;
        [NSLayoutConstraint activateConstraints:@[[row.topAnchor constraintEqualToAnchor:m.topAnchor],[row.bottomAnchor constraintEqualToAnchor:m.bottomAnchor],[row.leadingAnchor constraintEqualToAnchor:m.leadingAnchor],[row.trailingAnchor constraintEqualToAnchor:m.trailingAnchor]]];
    }
    return cell;
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(path.section==1 && (mode.selectedSegmentIndex || path.row))[fields[mode.selectedSegmentIndex?path.row+1:0] becomeFirstResponder];
}
@end
