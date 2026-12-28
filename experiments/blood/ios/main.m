#import <UIKit/UIKit.h>
#import "../build/node.h"

enum {
    Bold = 1, Italic = 2, Underline = 4, Strike = 8, Highlight = 16, Code = 32,
    Link = 64, Folded = 128, Revealed = 256, Destination = 512,
    Tag = 8192, Spoiler = 16384, Quote = 32768
};

static NSArray<NSString *> *colors(void) {
    return @[@"", @"🔴", @"🟠", @"🟡", @"🟢", @"🔵", @"🟣"];
}

static BOOL safeURL(NSString *url) {
    // Reject delimiters that could terminate the Markdown destination early.
    if (!url.length || [url rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound ||
        [url rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [url rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"()\\"]].location != NSNotFound) return NO;
    NSURLComponents *parts = [NSURLComponents componentsWithString:url encodingInvalidCharacters:NO];
    return ([@"https" isEqual:parts.scheme.lowercaseString] || [@"http" isEqual:parts.scheme.lowercaseString]) &&
           parts.host.length && !parts.user && !parts.password && parts.URL != nil;
}

@interface NodeEditor : UITextView
@property(nonatomic, weak) UIViewController *presenter;
- (void)render;
- (void)navigate;
- (void)format:(NSString *)key;
- (void)pasteString:(NSString *)string;
- (void)installToolbar;
@end

@implementation NodeEditor {
    NSMutableArray<UIKeyCommand *> *_shortcuts;
    NSData *_lastStyles;
    NSString *_lastText;
    NSString *_readingText;
    NSTimer *_foldTimer;
    UIButton *_tagButton;
    NSMutableArray<UIButton *> *_pencils;
    NSUInteger _lastCaret;
    BOOL _changing;
}

- (NSString *)accessibilityValue {
    // During editing, UIKit needs the source offsets for spoken selection.
    return self.isFirstResponder ? super.accessibilityValue : _readingText;
}

- (NSAttributedString *)accessibilityAttributedValue {
    return self.isFirstResponder ? super.accessibilityAttributedValue :
        [[NSAttributedString alloc] initWithString:_readingText ?: @""];
}

- (BOOL)resignFirstResponder {
    BOOL resigned = [super resignFirstResponder];
    if (resigned) [self render];
    return resigned;
}

- (void)unmarkText {
    [super unmarkText];
    [self render];
}

- (void)navigate {
    if (_changing || self.markedTextRange) return;
    if (!self.selectedRange.length && [_lastText isEqualToString:self.textStorage.string]) {
        NSRange label;
        NSRange link = [self linkAt:self.selectedRange label:&label];
        if (link.length) {
            NSUInteger left = NSMaxRange(label) + 2, right = NSMaxRange(link) - 1;
            NSUInteger caret = self.selectedRange.location;
            if (left < caret && caret < right) {
                _changing = YES;
                self.selectedRange = NSMakeRange(caret < _lastCaret ? left : right, 0);
                _changing = NO;
            }
        }
    }
    [_foldTimer invalidate];
    if (self.isFirstResponder && [_lastText isEqualToString:self.textStorage.string]) {
        __weak NodeEditor *editor = self;
        _foldTimer = [NSTimer scheduledTimerWithTimeInterval:0.15 repeats:NO block:^(NSTimer *timer) {
            (void)timer;
            [editor render];
        }];
    }
    [self drawSourceHoldingMarkers:_foldTimer.valid];
}

- (void)render {
    [_foldTimer invalidate];
    [self drawSourceHoldingMarkers:NO];
}

- (void)layoutSubviews {
    [super layoutSubviews];
    for (UIButton *button in _pencils) {
        UITextPosition *position = [self positionFromPosition:self.beginningOfDocument offset:button.tag];
        if (!position) continue;
        CGRect caret = [self caretRectForPosition:position];
        button.frame = CGRectMake(caret.origin.x - 3, CGRectGetMidY(caret) - 12, 24, 24);
    }
}

- (void)editDestination:(UIButton *)button {
    self.selectedRange = NSMakeRange(button.tag, 0);
    [self editLink];
}

- (void)drawSourceHoldingMarkers:(BOOL)hold {
    // Never restyle the keyboard's in-progress composition.
    if (_changing || self.markedTextRange) return;
    NSString *text = self.textStorage.string;
    NSUInteger count = text.length;
    NSMutableData *input = [NSMutableData dataWithLength:MAX(1, count) * sizeof(unichar)];
    [text getCharacters:input.mutableBytes range:NSMakeRange(0, count)];
    NSMutableData *styles = [NSMutableData dataWithLength:MAX(1, count) * sizeof(uint16_t)];
    uint16_t *style = styles.mutableBytes;
    NSRange selection = self.selectedRange;
    _lastCaret = selection.location;
    BOOL editing = self.isFirstResponder && selection.location != NSNotFound;
    uint32_t visible = node_layout(input.bytes, count, editing ? selection.location : UINT32_MAX,
                                   editing ? NSMaxRange(selection) : UINT32_MAX, style, count);

    BOOL sameText = [_lastText isEqualToString:text];
    const uint16_t *previous = _lastStyles.bytes;
    BOOL folding = NO, concealed = NO;
    for (NSUInteger i = 0; i < count; i++) {
        if (style[i] & Spoiler) concealed = YES;
        if (sameText && previous[i] == Revealed && style[i] == Folded) {
            if (hold && editing) style[i] = Revealed;
            else folding = YES;
        }
    }
    if (concealed || !editing) [self.layer removeAnimationForKey:@"emphasis"];
    if (sameText && [_lastStyles isEqualToData:styles]) return;
    _changing = YES;
    for (UIButton *button in _pencils) [button removeFromSuperview];
    _pencils = [NSMutableArray array];
    _lastStyles = styles;
    _lastText = text.copy;
    if (folding && editing && !concealed && !UIAccessibilityIsReduceMotionEnabled()) {
        CATransition *fade = [CATransition animation];
        fade.duration = 0.10;
        fade.type = kCATransitionFade;
        [self.layer addAnimation:fade forKey:@"emphasis"];
    }

    UIFont *font = [UIFont systemFontOfSize:17];
    NSMutableParagraphStyle *paragraph = [NSMutableParagraphStyle new];
    paragraph.minimumLineHeight = paragraph.maximumLineHeight = 25.5;
    UIColor *ink = [UIColor colorWithWhite:0.15 alpha:1];
    NSDictionary *base = @{NSFontAttributeName: font, NSForegroundColorAttributeName: ink,
                           NSParagraphStyleAttributeName: paragraph};
    // Preserve the UTF-16 indices UIKit uses for selection and undo.
    NSTextStorage *storage = self.textStorage;
    NSMutableOrderedSet<NSString *> *tags = [NSMutableOrderedSet orderedSet];
    NSMutableString *reading = [NSMutableString stringWithCapacity:visible];
    NSArray<UIColor *> *palette = @[UIColor.systemBlueColor, UIColor.systemRedColor,
        UIColor.systemOrangeColor, UIColor.systemYellowColor, UIColor.systemGreenColor,
        UIColor.systemBlueColor, UIColor.systemPurpleColor, UIColor.systemBlueColor];
    [storage beginEditing];
    [storage setAttributes:base range:NSMakeRange(0, count)];
    for (NSUInteger i = 0; i < count;) {
        NSUInteger start = i++;
        while (i < count && style[i] == style[start]) i++;
        NSRange run = NSMakeRange(start, i - start);
        uint16_t flags = style[start];
        if (flags == Folded || (flags == Destination && (!start || style[start-1] != Revealed))) {
            [storage addAttributes:@{NSFontAttributeName: [font fontWithSize:0.01],
                                     NSForegroundColorAttributeName: UIColor.clearColor} range:run];
            continue;
        }
        if (flags & (Revealed | Destination)) {
            [storage addAttribute:NSForegroundColorAttributeName value:UIColor.secondaryLabelColor range:run];
            if (flags == Destination && run.length > 2) {
                NSRange address = NSMakeRange(start + 1, run.length - 2);
                [storage addAttributes:@{NSFontAttributeName: [font fontWithSize:0.01],
                                         NSForegroundColorAttributeName: UIColor.clearColor} range:address];
                [storage addAttribute:NSKernAttributeName value:@18 range:NSMakeRange(address.location, 1)];
                UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
                button.tag = address.location;
                button.accessibilityLabel = @"Edit link";
                [button setImage:[UIImage systemImageNamed:@"square.and.pencil"] forState:UIControlStateNormal];
                [button addTarget:self action:@selector(editDestination:) forControlEvents:UIControlEventTouchUpInside];
                [_pencils addObject:button];
            }
            continue;
        }
        if (flags & Spoiler) {
            if (!start || !(style[start - 1] & Spoiler)) [reading appendString:@"Hidden spoiler"];
            [storage addAttributes:@{NSForegroundColorAttributeName: UIColor.clearColor,
                                     NSBackgroundColorAttributeName: UIColor.darkGrayColor} range:run];
            continue;
        }
        [reading appendString:[text substringWithRange:run]];
        UIFont *face = flags & Code ? [UIFont monospacedSystemFontOfSize:16 weight:UIFontWeightRegular] : font;
        UIFontDescriptorSymbolicTraits traits = face.fontDescriptor.symbolicTraits;
        if (flags & Bold) traits |= UIFontDescriptorTraitBold;
        if (flags & Italic) traits |= UIFontDescriptorTraitItalic;
        UIFontDescriptor *descriptor = [face.fontDescriptor fontDescriptorWithSymbolicTraits:traits];
        if (descriptor) face = [UIFont fontWithDescriptor:descriptor size:face.pointSize];
        UIColor *foreground = flags & (Link | Tag) ? UIColor.systemBlueColor :
                              flags & Quote ? UIColor.secondaryLabelColor : ink;
        [storage addAttributes:@{NSFontAttributeName: face, NSForegroundColorAttributeName: foreground} range:run];
        if (flags & (Underline | Link)) [storage addAttribute:NSUnderlineStyleAttributeName value:@1 range:run];
        if (flags & Strike) [storage addAttribute:NSStrikethroughStyleAttributeName value:@1 range:run];
        UIColor *background = nil;
        if (flags & Code) background = UIColor.secondarySystemBackgroundColor;
        if (flags & Highlight) background = [palette[(flags >> 10) & 7] colorWithAlphaComponent:0.24];
        if (flags & Tag) {
            background = [UIColor.systemBlueColor colorWithAlphaComponent:0.12];
            [tags addObject:[text substringWithRange:run]];
        }
        if (background) [storage addAttribute:NSBackgroundColorAttributeName value:background range:run];
    }
    [storage endEditing];
    for (UIButton *button in _pencils) [self addSubview:button];
    [self setNeedsLayout];
    if (!sameText) {
        NSMutableArray *options = [NSMutableArray array];
        __weak NodeEditor *editor = self;
        for (NSString *tag in tags) {
            [options addObject:[UIAction actionWithTitle:tag image:nil identifier:nil handler:^(UIAction *action) {
                (void)action;
                NSRange range = editor.selectedRange;
                NSString *prefix = [editor.text substringToIndex:range.location];
                if ([prefix hasSuffix:@"#"]) { range.location--; range.length++; }
                BOOL space = range.location && ![NSCharacterSet.whitespaceAndNewlineCharacterSet characterIsMember:[prefix characterAtIndex:range.location-1]];
                NSString *value = [NSString stringWithFormat:@"%@%@ ", space ? @" " : @"", tag];
                [editor change:range to:value select:NSMakeRange(range.location + value.length, 0)];
            }]];
        }
        _tagButton.menu = options.count ? [UIMenu menuWithChildren:options] : nil;
    }
    _readingText = reading;
    self.typingAttributes = base;
    _changing = NO;
}

// Keep edits on the same undo stack as keyboard input. Only replace the affected
// source range; assigning UITextView.text would discard the typing history.
- (void)change:(NSRange)range to:(NSString *)value select:(NSRange)selection {
    if (self.markedTextRange || NSMaxRange(range) > self.textStorage.length) return;
    NSString *before = [self.textStorage.string substringWithRange:range];
    NSRange previous = self.selectedRange;
    NSRange inserted = NSMakeRange(range.location, value.length);
    [self.undoManager registerUndoWithTarget:self handler:^(NodeEditor *editor) {
        [editor change:inserted to:before select:previous];
    }];
    _changing = YES;
    [self.textStorage replaceCharactersInRange:range withString:value];
    self.selectedRange = selection;
    _changing = NO;
    [self render];
    [NSNotificationCenter.defaultCenter postNotificationName:UITextViewTextDidChangeNotification object:self];
}

// Blood identifies valid destinations. Walk back from the closing bracket so
// editing works even when the label contains nested emphasis or an emoji.
- (NSRange)linkAt:(NSRange)selection label:(NSRange *)label {
    NSString *text = self.textStorage.string;
    const uint16_t *styles = _lastStyles.bytes;
    if (![_lastText isEqualToString:text]) return selection;
    for (NSUInteger i = 2; i < text.length; i++) {
        if (!(styles[i] & Destination) || [text characterAtIndex:i - 1] != ']') continue;
        NSUInteger end = i + 1;
        while (end < text.length && (styles[end] & Destination)) end++;
        NSUInteger opening = i - 2;
        while (opening && !((styles[opening] & (Folded | Revealed)) && [text characterAtIndex:opening] == '[')) opening--;
        if (opening <= selection.location && NSMaxRange(selection) <= end && end - i >= 2) {
            *label = NSMakeRange(opening + 1, i - 2 - opening);
            return NSMakeRange(opening, end - opening);
        }
        i = end - 1;
    }
    return selection;
}

- (void)setLink:(NSString *)url range:(NSRange)range label:(NSString *)label {
    if (!safeURL(url)) return;
    if (!label.length) label = url;
    NSString *link = [NSString stringWithFormat:@"[%@](%@)", label, url];
    [self change:range to:link select:NSMakeRange(range.location + 1, label.length)];
}

- (void)editLink {
    NSRange selection = self.selectedRange, labelRange = selection;
    NSRange range = [self linkAt:selection label:&labelRange];
    NSString *label = [self.textStorage.string substringWithRange:labelRange];
    if (range.length == labelRange.length && [label rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"[]\\\r\n"]].location != NSNotFound) {
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification, @"Select a single link label");
        return;
    }
    BOOL existing = range.length > labelRange.length;
    NSUInteger start = NSMaxRange(labelRange) + 2;
    NSString *current = existing ? [self.textStorage.string substringWithRange:NSMakeRange(start, NSMaxRange(range) - start - 1)] : @"";
    UIAlertController *alert = [UIAlertController alertControllerWithTitle:existing ? @"Edit link" : @"Add link"
        message:@"Enter an HTTP or HTTPS address." preferredStyle:UIAlertControllerStyleAlert];
    [alert addTextFieldWithConfigurationHandler:^(UITextField *field) {
        field.keyboardType = UIKeyboardTypeURL;
        field.autocapitalizationType = UITextAutocapitalizationTypeNone;
        field.autocorrectionType = UITextAutocorrectionTypeNo;
        field.placeholder = @"https://example.com";
        field.text = current;
    }];
    __weak UITextField *field = alert.textFields.firstObject;
    void (^resume)(void) = ^{
        [self becomeFirstResponder];
        self.selectedRange = selection;
    };
    UIAlertAction *save = [UIAlertAction actionWithTitle:@"Save" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action) {
        (void)action;
        NSString *url = field.text;
        resume();
        [self setLink:url range:range label:label];
    }];
    save.enabled = safeURL(current);
    [field addAction:[UIAction actionWithHandler:^(UIAction *action) {
        (void)action;
        save.enabled = safeURL(field.text);
    }] forControlEvents:UIControlEventEditingChanged];
    [alert addAction:save];
    if (existing) [alert addAction:[UIAlertAction actionWithTitle:@"Remove link" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *action) {
        (void)action;
        resume();
        [self change:range to:label select:NSMakeRange(range.location, label.length)];
    }]];
    [alert addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:^(UIAlertAction *action) {
        (void)action;
        resume();
    }]];
    [self.presenter presentViewController:alert animated:YES completion:nil];
}

- (void)pasteString:(NSString *)string {
    if (!string.length || self.markedTextRange) return;
    string = [string stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"];
    string = [[string componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet] componentsJoinedByString:@" "];
    NSRange selection = self.selectedRange;
    NSString *label = [self.textStorage.string substringWithRange:selection];
    if (selection.length && safeURL(string) &&
        [label rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"[]\\\r\n"]].location == NSNotFound) {
        NSRange inner = selection;
        NSRange range = [self linkAt:selection label:&inner];
        if (selection.location > NSMaxRange(inner) && NSMaxRange(selection) < NSMaxRange(range)) {
            [self change:selection to:string select:NSMakeRange(selection.location + string.length, 0)];
            return;
        }
        [self setLink:string range:range label:[self.textStorage.string substringWithRange:inner]];
        return;
    }
    [self change:selection to:string select:NSMakeRange(selection.location + string.length, 0)];
}

- (void)paste:(id)sender {
    (void)sender;
    [self pasteString:UIPasteboard.generalPasteboard.string];
}

- (void)format:(NSString *)key {
    if (self.markedTextRange || !self.isFirstResponder) return;
    if ([key isEqual:@"k"]) { [self editLink]; return; }
    NSString *text = self.textStorage.string;
    NSRange selection = self.selectedRange;
    if ([key isEqual:@"q"] || [key isEqual:@"t"]) {
        BOOL quote = [key isEqual:@"q"];
        NSString *prefix = quote ? @"> " : @"#";
        NSUInteger pos = quote ? [text lineRangeForRange:selection].location : selection.location;
        if (!quote && pos && [text characterAtIndex:pos - 1] == '#') pos--;
        BOOL remove = [[text substringFromIndex:pos] hasPrefix:prefix];
        if (remove) {
            NSUInteger start = MAX(selection.location, pos + prefix.length) - prefix.length;
            NSUInteger end = MAX(NSMaxRange(selection), pos + prefix.length) - prefix.length;
            [self change:NSMakeRange(pos, prefix.length) to:@"" select:NSMakeRange(start, end - start)];
        } else {
            if (!quote && pos && ![NSCharacterSet.whitespaceAndNewlineCharacterSet characterIsMember:[text characterAtIndex:pos-1]]) prefix = @" #";
            selection.location += prefix.length;
            [self change:NSMakeRange(pos, 0) to:prefix select:selection];
        }
        return;
    }
    NSString *fence = @{@"b": @"**", @"i": @"*", @"u": @"~", @"s": @"~~", @"h": @"==", @"e": @"`", @"p": @"||"}[key];
    BOOL color = [colors() containsObject:key];
    if (color) fence = @"==";
    if (!fence) return;
    NSString *opening = color ? [fence stringByAppendingString:key] : fence;
    NSString *left = [text substringToIndex:selection.location];
    NSString *right = [text substringFromIndex:NSMaxRange(selection)];
    NSString *body = [text substringWithRange:selection];
    NSRange range = selection;
    NSString *old = fence;
    if ([fence isEqual:@"=="]) {
        for (NSString *emoji in colors()) {
            NSString *candidate = [fence stringByAppendingString:emoji];
            if ([left hasSuffix:candidate]) old = candidate;
        }
    }
    BOOL wrapped = [left hasSuffix:old] && [right hasPrefix:fence];
    // A single * or ~ is not the outer half of a double delimiter.
    if (wrapped && ([key isEqual:@"i"] || [key isEqual:@"u"])) {
        NSString *pair = [fence stringByAppendingString:fence];
        if ([left hasSuffix:pair] && [right hasPrefix:pair] && ![left hasSuffix:[pair stringByAppendingString:fence]]) wrapped = NO;
    }
    if (wrapped) {
        range.location -= old.length;
        range.length += old.length + fence.length;
        if (!color || [old isEqual:opening]) {
            [self change:range to:body select:NSMakeRange(range.location, body.length)];
            return;
        }
    }
    NSString *value = [NSString stringWithFormat:@"%@%@%@", opening, body, fence];
    [self change:range to:value select:NSMakeRange(range.location + opening.length, body.length)];
}

- (void)shortcut:(UIKeyCommand *)command { [self format:command.input]; }

- (NSArray<UIKeyCommand *> *)keyCommands {
    return [(super.keyCommands ?: @[]) arrayByAddingObjectsFromArray:_shortcuts ?: @[]];
}

- (void)installToolbar {
    _shortcuts = [NSMutableArray array];
    UIScrollView *bar = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 0, 320, 46)];
    bar.autoresizingMask = UIViewAutoresizingFlexibleWidth;
    bar.backgroundColor = UIColor.secondarySystemBackgroundColor;
    bar.showsHorizontalScrollIndicator = NO;
    __weak NodeEditor *editor = self;
    CGFloat x = 4;
    for (NSArray<NSString *> *item in @[@[@"b", @"Bold", @"bold"], @[@"i", @"Italic", @"italic"],
        @[@"u", @"Underline", @"underline"], @[@"s", @"Strikethrough", @"strikethrough"],
        @[@"h", @"Highlight", @"highlighter"], @[@"k", @"Link", @"link"], @[@"e", @"Code", @"chevron.left.forwardslash.chevron.right"],
        @[@"t", @"Tag", @"number"], @[@"p", @"Spoiler", @"eye.slash"], @[@"q", @"Quote", @"text.quote"]]) {
        NSString *key = item[0];
        UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
        button.frame = CGRectMake(x, 1, 44, 44);
        button.tintColor = UIColor.labelColor;
        button.accessibilityLabel = item[1];
        if ([key isEqual:@"t"]) {
            _tagButton = button;
            button.accessibilityHint = @"Touch and hold to reuse a tag from this bullet";
        }
        [button setImage:[UIImage systemImageNamed:item[2]] forState:UIControlStateNormal];
        [button addAction:[UIAction actionWithHandler:^(UIAction *action) {
            (void)action;
            [editor format:key];
        }] forControlEvents:UIControlEventTouchUpInside];
        if ([key isEqual:@"h"]) {
            NSMutableArray *actions = [NSMutableArray array];
            NSArray *names = @[@"Default", @"Red", @"Orange", @"Yellow", @"Green", @"Blue", @"Purple"];
            for (NSString *emoji in colors()) {
                NSString *title = [NSString stringWithFormat:@"%@ %@", emoji, names[actions.count]];
                [actions addObject:[UIAction actionWithTitle:title image:nil identifier:nil handler:^(UIAction *action) {
                    (void)action;
                    [editor format:emoji];
                }]];
            }
            button.menu = [UIMenu menuWithChildren:actions];
            button.accessibilityHint = @"Touch and hold to choose a color";
        }
        [bar addSubview:button];
        x += 44;
        UIKeyModifierFlags modifiers = UIKeyModifierCommand;
        if (![@[@"b", @"i", @"u", @"k"] containsObject:key]) modifiers |= UIKeyModifierShift;
        UIKeyCommand *command = [UIKeyCommand keyCommandWithInput:key modifierFlags:modifiers action:@selector(shortcut:)];
        command.discoverabilityTitle = item[1];
        command.wantsPriorityOverSystemBehavior = YES;
        [_shortcuts addObject:command];
    }
    bar.contentSize = CGSizeMake(x + 4, 46);
    self.inputAccessoryView = bar;
}
@end

#import "probe.inc"

@interface NodeController : UIViewController <UITextViewDelegate>
@end

@implementation NodeController
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.whiteColor;
    UIView *dot = [UIView new];
    dot.backgroundColor = [UIColor colorWithWhite:0.27 alpha:1];
    dot.layer.cornerRadius = 3;
    dot.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:dot];

    NodeEditor *editor = [NodeEditor new];
    editor.presenter = self;
    [editor installToolbar];
    editor.translatesAutoresizingMaskIntoConstraints = NO;
    editor.accessibilityLabel = @"Bullet";
    editor.textContainer.lineFragmentPadding = 0;
    editor.textContainerInset = UIEdgeInsetsMake(10, 0, 10, 0);
    editor.scrollEnabled = NO;
    editor.text = @"Take a **quiet** walk before sunset.";
    editor.delegate = self;
    [self.view addSubview:editor];
    UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [dot.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:22],
        [dot.centerYAnchor constraintEqualToAnchor:editor.topAnchor constant:22.75],
        [dot.widthAnchor constraintEqualToConstant:6],
        [dot.heightAnchor constraintEqualToConstant:6],
        [editor.leadingAnchor constraintEqualToAnchor:dot.trailingAnchor constant:12],
        [editor.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],
        [editor.topAnchor constraintEqualToAnchor:safe.topAnchor constant:24],
        [editor.heightAnchor constraintGreaterThanOrEqualToConstant:44]
    ]];
    [editor render];
    if ([NSProcessInfo.processInfo.arguments containsObject:@"--probe"]) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            runProbe(editor);
        });
    }
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if (touches.anyObject.view == self.view) [self.view endEditing:YES];
    [super touchesEnded:touches withEvent:event];
}

- (void)textViewDidBeginEditing:(NodeEditor *)editor { [editor render]; }
- (void)textViewDidEndEditing:(NodeEditor *)editor { [editor render]; }
- (void)textViewDidChange:(NodeEditor *)editor { [editor render]; }
- (void)textViewDidChangeSelection:(NodeEditor *)editor { [editor navigate]; }
@end

@interface NodeScene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation NodeScene
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session
      options:(UISceneConnectionOptions *)options {
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.rootViewController = [NodeController new];
    [self.window makeKeyAndVisible];
}
@end

@interface NodeApp : UIResponder <UIApplicationDelegate>
@end
@implementation NodeApp
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(NodeApp.class));
    }
}
