// The first two bits match the Blood token registry. Bit 4 is reserved for Litany.
enum { BibleOff=1, DailyOff=2, EmbedsOff=8, FocusOff=16 };
static NSString *const WeekHelp=@"Regroups Daily notes in this outline. Dates and text stay the same.";

@interface PluginSettings : UITableViewController
@property(nonatomic) uint32_t disabled;
@property(nonatomic) BOOL focusing;
@property(nonatomic) BOOL hasReflection;
@property(nonatomic) BOOL emptyDate;
@property(nonatomic) BOOL hasEntry;
@property(nonatomic) BOOL dailyOptions;
@property(nonatomic,copy) void (^savedTiming)(void);
@property(nonatomic,copy) void (^changed)(uint32_t);
@property(nonatomic,strong) UISegmentedControl *week;
@property(nonatomic,copy) void (^closed)(void);
@end

@implementation PluginSettings
- (void)viewDidLoad {
    [super viewDidLoad];
    self.title=self.dailyOptions?@"Daily settings":@"Plugins";
    self.tableView.backgroundColor=UIColor.systemGroupedBackgroundColor;
    self.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose target:self action:@selector(close)];
}
- (void)close { [self dismissViewControllerAnimated:YES completion:self.closed]; }
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView { return self.dailyOptions?2:1; }
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section { return self.dailyOptions?(section?2:1):(self.week?6:5); }
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(self.dailyOptions)return;
    if(self.week && path.row==2){
        PluginSettings *page=[[PluginSettings alloc] initWithStyle:UITableViewStyleInsetGrouped];
        page.dailyOptions=YES;page.week=self.week;page.disabled=self.disabled;
        page.changed=self.changed;page.closed=self.closed;
        [self.navigationController pushViewController:page animated:YES];
        return;
    }
    if(path.row!=(self.week?5:4) || (self.disabled&FocusOff))return;
    FocusPicker *page=[[FocusPicker alloc] initWithStyle:UITableViewStyleInsetGrouped];
    __weak PluginSettings *owner=self;
    page.saveDefaults=^{PluginSettings *settings=owner;if(!settings)return;[settings.tableView reloadRowsAtIndexPaths:@[path] withRowAnimation:UITableViewRowAnimationNone];settings.savedTiming();};
    [self.navigationController.sheetPresentationController animateChanges:^{self.navigationController.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;}];
    [self.navigationController pushViewController:page animated:YES];
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if(!self.dailyOptions)return nil;
    if(!section)return @"Week starts on";
    return (self.disabled&DailyOff)?@"Turn on Daily notes to change these settings.":@"On this iPhone";
}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    if(self.dailyOptions)return section?nil:WeekHelp;
    return @"Plugin switches apply on this device. Turning off a plugin leaves your notes intact.";
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)index {
    if(self.dailyOptions && !index.section){
        UITableViewCell *cell=[UITableViewCell new];cell.selectionStyle=UITableViewCellSelectionStyleNone;
        UISegmentedControl *days=self.week;
        days.translatesAutoresizingMaskIntoConstraints=NO;[cell.contentView addSubview:days];
        UILayoutGuide *m=cell.contentView.layoutMarginsGuide;
        [NSLayoutConstraint activateConstraints:@[[days.topAnchor constraintEqualToAnchor:m.topAnchor],[days.bottomAnchor constraintEqualToAnchor:m.bottomAnchor],[days.leadingAnchor constraintEqualToAnchor:m.leadingAnchor],[days.trailingAnchor constraintEqualToAnchor:m.trailingAnchor]]];
        return cell;
    }
    NSInteger i=index.row;
    if(!self.dailyOptions && self.week && i==2){
        UITableViewCell *cell=[UITableViewCell new];
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        line.text=@"Daily settings";
        line.secondaryText=(self.disabled&DailyOff)?@"Week starts on":@"Week start, launch and calendar";
        line.secondaryTextProperties.numberOfLines=0;line.secondaryTextProperties.color=DetailInk();
        cell.contentConfiguration=line;cell.accessoryType=UITableViewCellAccessoryDisclosureIndicator;
        cell.accessibilityTraits=UIAccessibilityTraitButton;
        return cell;
    }
    if(self.week && i>2)i--;
    if(i==4){
        UITableViewCell *cell=[UITableViewCell new];
        UIListContentConfiguration *line=cell.defaultContentConfiguration;
        BOOL enabled=!(self.disabled&FocusOff);
        line.text=@"Focus settings";
        NSArray *timing=FocusTiming();
        line.secondaryText=enabled?[NSString stringWithFormat:@"%@ min focus · %@ min break · %@",timing[1],timing[2],FocusCues()?@"Timer sounds on":@"Timer sounds off"]:@"Turn on Focus sessions to change settings.";
        line.secondaryTextProperties.numberOfLines=0;line.secondaryTextProperties.color=DetailInk();
        line.textProperties.color=enabled?UIColor.labelColor:UIColor.secondaryLabelColor;
        cell.contentConfiguration=line;cell.accessoryType=enabled?UITableViewCellAccessoryDisclosureIndicator:UITableViewCellAccessoryNone;
        cell.userInteractionEnabled=enabled;
        cell.accessibilityTraits=UIAccessibilityTraitButton|(enabled?0:UIAccessibilityTraitNotEnabled);
        return cell;
    }
    BOOL daily=index.section==1;
    uint32_t flag=daily?0:(uint32_t[]){BibleOff,DailyOff,EmbedsOff,FocusOff}[i];
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:nil];
    cell.selectionStyle=UITableViewCellSelectionStyleNone;
    UIListContentConfiguration *content=cell.defaultContentConfiguration;
    content.text=daily?@[@"Start on Today",@"Show week strip"][i]:@[@"Bible references",@"Daily notes",@"Embeds",@"Focus sessions"][i];
    content.secondaryText=daily?@[@"Open today’s note on launch. Empty days stay blank until you write.",@"See the week above each daily note."][i]:@[@"Link passages like John 3:16.",
        self.hasEntry?@"Save or clear your entry before turning this off.":self.emptyDate?@"Turning this off returns you to Home.":@"Use the calendar and date links. When off, Quick add starts at Home.",
        @"Play media here with permission each time. When off, show links only.",
        self.hasReflection?@"Save or skip your reflection before turning this off.":self.focusing?@"Turning this off ends your current session.":@"Set a timer for one bullet at a time."][i];
    content.secondaryTextProperties.color=UIColor.secondaryLabelColor;
    if(daily && (self.disabled&DailyOff))content.textProperties.color=UIColor.secondaryLabelColor;
    content.textProperties.numberOfLines=content.secondaryTextProperties.numberOfLines=0;
    cell.contentConfiguration=content;
    UISwitch *toggle=[UISwitch new];
    toggle.on=daily?(i?![NSUserDefaults.standardUserDefaults boolForKey:@"HideWeekStrip"]:[NSUserDefaults.standardUserDefaults boolForKey:@"StartOnToday"]):!(self.disabled&flag);
    toggle.enabled=daily?!(self.disabled&DailyOff):flag==DailyOff?!self.hasEntry:flag!=FocusOff||!self.hasReflection;
    toggle.accessibilityLabel=content.text;toggle.accessibilityHint=content.secondaryText;
    __weak PluginSettings *owner=self;
    [toggle addAction:[UIAction actionWithHandler:^(UIAction *a){
        PluginSettings *page=owner;if(!page)return;
        BOOL on=[(UISwitch *)a.sender isOn];
        if(daily){
            [NSUserDefaults.standardUserDefaults setBool:i?!on:on forKey:i?@"HideWeekStrip":@"StartOnToday"];
            if(i)page.changed(page.disabled);
            return;
        }
        page.disabled=on?page.disabled&~flag:page.disabled|flag;
        page.changed(page.disabled);
        if(flag==DailyOff){
            page.emptyDate=NO;
            [page.tableView reloadData];
        }
        if(flag==FocusOff)[page.tableView reloadRowsAtIndexPaths:@[[NSIndexPath indexPathForRow:index.row+1 inSection:0]] withRowAnimation:UITableViewRowAnimationNone];
        if(flag==FocusOff && page.focusing && (page.disabled&FocusOff)) {
            page.focusing=NO;
            UITableViewCell *row=[page.tableView cellForRowAtIndexPath:index];
            UIListContentConfiguration *normal=(UIListContentConfiguration *)row.contentConfiguration;
            normal.secondaryText=@"Set a timer for one bullet at a time.";
            row.contentConfiguration=normal;
            ((UISwitch *)a.sender).accessibilityHint=normal.secondaryText;
        }
    }] forControlEvents:UIControlEventValueChanged];
    cell.accessoryView=toggle;
    return cell;
}
@end
