#import "BloodViewController.h"
static NSURL *TransferScratch(void) {
    return [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:@"DotflowyTransfers"] isDirectory:YES];
}
static NSURL *PickerInbox(void) {
    NSString *name=[NSBundle.mainBundle.bundleIdentifier stringByAppendingString:@"-Inbox"];
    return [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name] isDirectory:YES];
}
#import "Editor.h"
#if TARGET_OS_SIMULATOR
// Stop automatic replacement at touch-down, before UIKit has even opened
// the menu or placed the caret. Never consume or delay the event.
@interface LabWindow : UIWindow
@end
@implementation LabWindow
- (void)sendEvent:(UIEvent *)event {
    if((event.type==UIEventTypeTouches || event.type==UIEventTypePresses) && [self.rootViewController isKindOfClass:Editor.class])
        [(Editor *)self.rootViewController interacted];
    [super sendEvent:event];
}
@end
#endif
@interface Host : UIResponder <UIApplicationDelegate>
@end
@implementation Host
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
    // A force quit can interrupt Quick Look, a share or a picker retry.
    // These folders hold only this app's temporary copies, never originals.
    [NSFileManager.defaultManager removeItemAtURL:TransferScratch() error:nil];
    [NSFileManager.defaultManager removeItemAtURL:PickerInbox() error:nil];
    return YES;
}
@end
@interface OutlineScene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow *window;
@end
@implementation OutlineScene
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    Class window=UIWindow.class;
#if TARGET_OS_SIMULATOR
    if([NSUserDefaults.standardUserDefaults boolForKey:@"SyncLab"])window=LabWindow.class;
#endif
    self.window = [[window alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.overrideUserInterfaceStyle=[NSUserDefaults.standardUserDefaults integerForKey:@"Appearance"];
    Editor *editor=[[Editor alloc] initWithSnapshotURL:[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:@"note"]]];
    self.window.rootViewController = editor;
    [self.window makeKeyAndVisible];
    if(!options.URLContexts.count && !options.userActivities.count && !options.notificationResponse && !options.shortcutItem)[editor startOnToday];
}
@end
int main(int argc, char **argv) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass(Host.class)); }
}
