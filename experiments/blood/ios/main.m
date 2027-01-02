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

static UIColor *grain(void) {
    static UIColor *tile;
    if (!tile) {
        UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(80, 32)];
        tile = [UIColor colorWithPatternImage:[renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
            uint32_t seed = 42;
            for (int y = 0; y < 64; y++) for (int x = 0; x < 160; x++) {
                seed = seed * 1664525u + 1013904223u;
                CGFloat v = 0.69 + (seed >> 24) / 1300.0;
                CGContextSetRGBFillColor(ctx.CGContext, v, v + .024, v + .064, 1);
                CGContextFillRect(ctx.CGContext, CGRectMake(x/2., y/2., .5, .5));
            }
        }]];
    }
    return tile;
}

// Only pair markers Blood recognized. Keep the source range separate from the
// body so a selection inside nested styles never consumes its neighbors' fences.
@interface Span : NSObject
@property NSRange range, body;
@property(copy) NSString *key;
@end
@implementation Span
@end

static NSArray<Span *> *spans(NSString *text, const uint32_t *ranges, NSUInteger count) {
    NSMutableArray<Span *> *result = [NSMutableArray arrayWithCapacity:count];
    NSDictionary *keys = @{@"**":@"b", @"__":@"b", @"*":@"i", @"_":@"i", @"~":@"u",
                           @"~~":@"s", @"==":@"h", @"`":@"e", @"||":@"p", @"[":@"k"};
    for (NSUInteger i = 0; i < count; i++, ranges += 4) {
        NSUInteger start = ranges[0], body = ranges[1], close = ranges[2], end = ranges[3];
        Span *span = [Span new];
        span.key = keys[[text substringWithRange:NSMakeRange(start, MIN(2, body - start))]];
        span.range = NSMakeRange(start, end - start);
        span.body = NSMakeRange(body, close - body);
        [result addObject:span];
    }
    return result;
}

static BOOL contains(NSRange range, NSRange part) {
    return range.location <= part.location && NSMaxRange(part) <= NSMaxRange(range);
}

static NSString *markdownURL(NSString *url) {
    return [[url stringByReplacingOccurrencesOfString:@"(" withString:@"%28"]
            stringByReplacingOccurrencesOfString:@")" withString:@"%29"];
}

// Match src/data/links.ts: ordinary bracket pairs stay readable, but a
// nested, unmatched or destination-opening bracket needs escaping.
static NSString *encodeLinkLabel(NSString *title) {
    NSString *label = [title stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"];
    NSString *pairs = @"^(?:[^\\[\\]]|\\[[^\\[\\]]*\\](?!\\())*$";
    if ([title rangeOfString:pairs options:NSRegularExpressionSearch].location != NSNotFound) return label;
    return [[label stringByReplacingOccurrencesOfString:@"[" withString:@"\\["]
            stringByReplacingOccurrencesOfString:@"]" withString:@"\\]"];
}

static NSString *decodeLinkLabel(NSString *label) {
    if (![label containsString:@"\\"]) return label;
    // Legacy paths like C:\[Archive]\report used literal backslashes.
    // Only an odd number of backslashes escapes the opening bracket.
    NSString *escapedOpen = @"(?<!\\\\)(?:\\\\\\\\)*\\\\\\[";
    NSString *literalPairs = @"^(?:[^\\[\\]]|\\[[^\\[\\]]*(?<!\\\\)\\](?!\\())*$";
    if ([label rangeOfString:escapedOpen options:NSRegularExpressionSearch].location != NSNotFound &&
        [label rangeOfString:literalPairs options:NSRegularExpressionSearch].location != NSNotFound) return label;
    return [label stringByReplacingOccurrencesOfString:@"\\\\([\\\\\\[\\]])" withString:@"$1"
        options:NSRegularExpressionSearch range:NSMakeRange(0, label.length)];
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
- (BOOL)allowChange:(NSRange)range replacement:(NSString *)value;
@end

@implementation NodeEditor {
    NSMutableArray<UIKeyCommand *> *_shortcuts;
    NSData *_lastStyles;
    NSString *_lastText;
    NSString *_readingText;
    NSTimer *_foldTimer;
    UIButton *_tagButton;
    NSOrderedSet<NSString *> *_visibleTags;
    NSMutableArray<UIButton *> *_pencils;
    NSArray<Span *> *_spans;
    NSMutableArray<NSValue *> *_spoilers;
    NSMutableArray<UIView *> *_covers;
    NSMutableDictionary<NSString *, UIButton *> *_tools;
    NSRange _lastSelection;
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

// VoiceOver treats the editable text as one element, not a button container.
- (NSArray<UIAccessibilityCustomAction *> *)accessibilityCustomActions {
    NSMutableArray *actions = [NSMutableArray arrayWithArray:super.accessibilityCustomActions];
    __weak NodeEditor *editor = self;
    for (UIButton *button in _pencils) {
        [actions addObject:[[UIAccessibilityCustomAction alloc] initWithName:button.accessibilityLabel
            actionHandler:^BOOL(UIAccessibilityCustomAction *action) {
                (void)action;
                if (button.superview != editor || editor.markedTextRange) return NO;
                [editor editDestination:button];
                return YES;
            }]];
    }
    return actions;
}

- (BOOL)resignFirstResponder {
    BOOL resigned = [super resignFirstResponder];
    if (resigned) [self render];
    return resigned;
}

// UIKit can start composition without calling shouldChangeTextInRange.
// Check the original selection once, before the keyboard owns the range.
- (void)setMarkedText:(NSString *)text selectedRange:(NSRange)range {
    if (!self.markedTextRange && text.length && ![self allowChange:self.selectedRange replacement:text]) return;
    [super setMarkedText:text selectedRange:range];
}

- (void)unmarkText {
    [super unmarkText];
    [self render];
}

- (void)navigate {
    if (_changing || self.markedTextRange || self.selectedRange.location == NSNotFound) return;
    if ([_lastText isEqualToString:self.textStorage.string]) {
        NSUInteger a = self.selectedRange.location, b = NSMaxRange(self.selectedRange);
        for (Span *span in _spans) {
            if (![span.key isEqual:@"k"]) continue;
            NSUInteger left = NSMaxRange(span.body) + 2, right = NSMaxRange(span.range) - 1;
            if (left < a && a < right) a = a < _lastSelection.location ? left : right;
            if (!self.selectedRange.length) b = a;
            else if (left < b && b < right) b = b < NSMaxRange(_lastSelection) ? left : right;
        }
        if (a != self.selectedRange.location || b != NSMaxRange(self.selectedRange)) {
            _changing = YES;
            self.selectedRange = NSMakeRange(MIN(a,b), MAX(a,b) - MIN(a,b));
            _changing = NO;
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
    NSUInteger used = 0;
    for (NSValue *value in _spoilers) {
        NSRange run = value.rangeValue;
        if (NSMaxRange(run) > self.textStorage.length) continue;
        UITextPosition *a = [self positionFromPosition:self.beginningOfDocument offset:run.location];
        UITextPosition *b = [self positionFromPosition:a offset:run.length];
        for (UITextSelectionRect *piece in [self selectionRectsForRange:[self textRangeFromPosition:a toPosition:b]]) {
            CGRect rect = piece.rect;
            if (rect.size.width <= 0 || !CGRectIntersectsRect(rect, self.bounds)) continue;
            if (used == _covers.count) {
                UIView *cover = [UIView new];
                cover.backgroundColor = grain();
                cover.userInteractionEnabled = NO;
                cover.layer.cornerRadius = 9;
                cover.clipsToBounds = YES;
                [_covers addObject:cover];
                [self addSubview:cover];
            }
            _covers[used++].frame = CGRectInset(rect, 0, MAX(0, (rect.size.height - 21)/2));
        }
    }
    while (_covers.count > used) {
        [_covers.lastObject removeFromSuperview];
        [_covers removeLastObject];
    }
    for (UIButton *button in _pencils) {
        UITextPosition *position = [self positionFromPosition:self.beginningOfDocument offset:button.tag];
        if (!position) continue;
        CGRect caret = [self caretRectForPosition:position];
        button.frame = CGRectMake(caret.origin.x - 3, CGRectGetMidY(caret) - 12, 24, 24);
    }
}

- (void)editDestination:(UIButton *)button {
    if (self.markedTextRange) return;
    [self editLinkAt:NSMakeRange(button.tag, 0)];
}

- (CGSize)intrinsicContentSize {
    CGFloat width = self.bounds.size.width;
    CGFloat height = width ? [self sizeThatFits:CGSizeMake(width, CGFLOAT_MAX)].height : 0;
    return CGSizeMake(UIViewNoIntrinsicMetric, MAX(46, ceil(height)));
}

- (NSRange)visibleSelection:(NSRange)range {
    if (!range.length) return range;
    if (!range.location && range.length > 2 && [self.textStorage.string hasPrefix:@"> "]) range = NSMakeRange(2, range.length - 2);
    for (Span *span in _spans.reverseObjectEnumerator) {
        if (NSEqualRanges(span.range, range)) range = span.body;
    }
    return range;
}

- (void)updateTools:(NSRange)selection styles:(const uint16_t *)styles {
    NSMutableSet *active = [NSMutableSet set], *mixed = [NSMutableSet set];
    NSRange visible = [self visibleSelection:selection];
    for (Span *span in _spans) {
        if (contains(span.body, visible) ||
            ([span.key isEqual:@"k"] && contains(span.range, selection))) [active addObject:span.key];
        else if (NSIntersectionRange(span.body, selection).length) [mixed addObject:span.key];
    }
    if ([self.textStorage.string hasPrefix:@"> "]) [active addObject:@"q"];
    if (selection.location < self.textStorage.length && (styles[selection.location] & Tag)) {
        [active addObject:@"t"];
    }
    for (NSString *key in _tools) {
        UIButton *button = _tools[key];
        button.selected = [active containsObject:key];
        BOOL partial = !button.selected && [mixed containsObject:key];
        button.accessibilityValue = partial ? @"Mixed" : nil;
        button.backgroundColor = partial ? UIColor.systemGray4Color : UIColor.clearColor;
    }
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
    _lastSelection = selection;
    BOOL editing = self.isFirstResponder && selection.location != NSNotFound;
    NSMutableData *ranges = [NSMutableData dataWithLength:MAX(1, 2 * count) * sizeof(uint32_t)];
    uint32_t spanCount = node_layout(input.bytes, count, editing ? selection.location : UINT32_MAX,
                                    editing ? NSMaxRange(selection) : UINT32_MAX, style, count, ranges.mutableBytes, 2 * count);

    BOOL sameText = [_lastText isEqualToString:text];
    if (!sameText || ![_lastStyles isEqualToData:styles]) _spans = spans(text, ranges.bytes, spanCount);
    [self updateTools:selection styles:style];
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
    _spoilers = [NSMutableArray array];
    if (!_covers) _covers = [NSMutableArray array];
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
    // Leave room between lines for the system's selection handles.
    paragraph.lineSpacing = 12;
    UIColor *ink = [UIColor colorWithWhite:0.15 alpha:1];
    NSDictionary *base = @{NSFontAttributeName: font, NSForegroundColorAttributeName: ink,
                           NSParagraphStyleAttributeName: paragraph};
    // Preserve the UTF-16 indices UIKit uses for selection and undo.
    NSTextStorage *storage = self.textStorage;
    NSMutableOrderedSet<NSString *> *tags = [NSMutableOrderedSet orderedSet];
    NSMutableString *reading = [NSMutableString stringWithCapacity:count];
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
                UIImageSymbolConfiguration *size = [UIImageSymbolConfiguration configurationWithPointSize:13];
                [button setImage:[UIImage systemImageNamed:@"square.and.pencil" withConfiguration:size] forState:UIControlStateNormal];
                [button addTarget:self action:@selector(editDestination:) forControlEvents:UIControlEventTouchUpInside];
                [_pencils addObject:button];
            }
            continue;
        }
        if (flags & Spoiler) {
            if (!start || !(style[start - 1] & Spoiler)) [reading appendString:@"Hidden spoiler"];
            NSUInteger end = i;
            while (end < count && (style[end] & Spoiler)) end++;
            run.length = end - start;
            i = end;
            [_spoilers addObject:[NSValue valueWithRange:run]];
            [storage addAttribute:NSForegroundColorAttributeName value:UIColor.clearColor range:run];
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
    // Moving the caret can reveal or conceal spoiler tags without editing.
    if (![_visibleTags isEqualToOrderedSet:tags]) {
        _visibleTags = tags.copy;
        NSMutableArray *options = [NSMutableArray array];
        __weak NodeEditor *editor = self;
        for (NSString *tag in tags) {
            [options addObject:[UIAction actionWithTitle:tag image:nil identifier:nil handler:^(UIAction *action) {
                (void)action;
                NSRange range = editor.selectedRange;
                if (range.location == NSNotFound || ![editor allowChange:range replacement:tag]) return;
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
    [self invalidateIntrinsicContentSize];
}

// Keep edits on the same undo stack as keyboard input. Only replace the affected
// source range; assigning UITextView.text would discard the typing history.
- (void)change:(NSRange)range to:(NSString *)value select:(NSRange)selection {
    if (self.markedTextRange || range.location > self.textStorage.length || NSMaxRange(range) > self.textStorage.length) return;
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
    [self scrollRangeToVisible:selection];
    [NSNotificationCenter.defaultCenter postNotificationName:UITextViewTextDidChangeNotification object:self];
}

- (NSRange)linkAt:(NSRange)selection label:(NSRange *)label {
    for (Span *span in _spans) {
        if ([span.key isEqual:@"k"] && contains(span.range, selection)) {
            *label = span.body;
            return span.range;
        }
    }
    return selection;
}

// Deleting the compact pencil unlinks without exposing or truncating the URL.
- (void)deleteBackward {
    NSRange deletion = self.selectedRange;
    if (!deletion.length && deletion.location != NSNotFound && deletion.location) {
        deletion = NSMakeRange(deletion.location - 1, 1);
    }
    if ([self allowChange:deletion replacement:@""]) [super deleteBackward];
}

- (BOOL)allowChange:(NSRange)range replacement:(NSString *)value {
    if (self.markedTextRange || _changing || self.undoManager.isUndoing || self.undoManager.isRedoing) return YES;
    if (value.length && [value rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return NO;
    if (![_lastText isEqualToString:self.textStorage.string]) return YES;
    for (Span *span in _spans) {
        if (![span.key isEqual:@"k"]) continue;
        NSUInteger left = NSMaxRange(span.body) + 2, right = NSMaxRange(span.range) - 1;
        NSRange address = NSMakeRange(left, right - left);
        if (address.length && !range.length && contains(address, range)) return NO;
        if (!NSIntersectionRange(address, range).length || contains(range, span.range)) continue;
        if (!value.length && contains(address, range)) {
            NSString *title = decodeLinkLabel([_lastText substringWithRange:span.body]);
            [self change:span.range to:title select:NSMakeRange(span.range.location + title.length, 0)];
        }
        return NO;
    }
    return YES;
}

- (void)setLink:(NSString *)url range:(NSRange)range label:(NSString *)label {
    if (!safeURL(url)) return;
    // A larger replacement range includes the existing Markdown wrapper.
    if (range.length == label.length) label = encodeLinkLabel(label.length ? label : url);
    NSString *link = [NSString stringWithFormat:@"[%@](%@)", label, url];
    if (![self allowChange:range replacement:link]) return;
    [self change:range to:link select:NSMakeRange(range.location + 1, label.length)];
}

- (void)editLinkAt:(NSRange)target {
    NSRange selection = self.selectedRange, labelRange = target;
    NSRange range = [self linkAt:target label:&labelRange];
    NSString *label = [self.textStorage.string substringWithRange:labelRange];
    if (range.length == labelRange.length && [label rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) {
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
        field.accessibilityLabel = @"Link address";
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
        NSString *url = markdownURL(field.text);
        resume();
        if (existing && contains(labelRange, selection) && safeURL(url)) {
            [self change:NSMakeRange(start, current.length) to:url select:selection];
        } else [self setLink:url range:range label:label];
    }];
    save.enabled = safeURL(current);
    [field addAction:[UIAction actionWithHandler:^(UIAction *action) {
        (void)action;
        save.enabled = safeURL(markdownURL(field.text));
    }] forControlEvents:UIControlEventEditingChanged];
    [alert addAction:save];
    if (existing) [alert addAction:[UIAlertAction actionWithTitle:@"Remove link" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *action) {
        (void)action;
        resume();
        NSString *title = decodeLinkLabel(label);
        [self change:range to:title select:NSMakeRange(range.location, title.length)];
    }]];
    [alert addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:^(UIAlertAction *action) {
        (void)action;
        resume();
    }]];
    [self.presenter presentViewController:alert animated:YES completion:nil];
}

- (void)pasteString:(NSString *)string {
    if (!string.length || self.markedTextRange || self.selectedRange.location == NSNotFound) return;
    string = [string stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"];
    string = [[string componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet] componentsJoinedByString:@" "];
    NSRange selection = self.selectedRange;
    NSRange inner = selection;
    NSRange range = [self linkAt:selection label:&inner];
    NSString *url = markdownURL(string);
    if (selection.length && safeURL(url)) {
        [self setLink:url range:range label:[self.textStorage.string substringWithRange:inner]];
        return;
    }
    if (![self allowChange:selection replacement:string]) return;
    [self change:selection to:string select:NSMakeRange(selection.location + string.length, 0)];
}

- (void)paste:(id)sender {
    (void)sender;
    [self pasteString:UIPasteboard.generalPasteboard.string];
}

- (void)format:(NSString *)key {
    if (self.markedTextRange || !self.isFirstResponder || self.selectedRange.location == NSNotFound) return;
    if ([key isEqual:@"undo"]) { [self.undoManager undo]; return; }
    if ([key isEqual:@"redo"]) { [self.undoManager redo]; return; }
    if ([key isEqual:@"done"]) { [self resignFirstResponder]; return; }
    if ([key isEqual:@"k"]) { [self editLinkAt:self.selectedRange]; return; }
    NSString *text = self.textStorage.string;
    NSRange selection = self.selectedRange;
    if (![key isEqual:@"q"] && ![self allowChange:selection replacement:key.length ? key : @"=="]) return;
    if ([key isEqual:@"q"] || [key isEqual:@"t"]) {
        BOOL quote = [key isEqual:@"q"];
        NSString *prefix = quote ? @"> " : @"#";
        NSUInteger pos = quote ? 0 : selection.location;
        const uint16_t *styles = _lastStyles.bytes;
        if (!quote && _tools[@"t"].selected) while (pos && (styles[pos-1] & Tag)) pos--;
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
    if (color) key = @"h";
    NSRange range = selection;
    const uint16_t *flags = _lastStyles.bytes;
    if (!range.length && range.location && range.location < text.length &&
        (flags[range.location-1] & (Folded | Revealed)) && (flags[range.location] & (Folded | Revealed))) return;
    if (!range.location && range.length > 2 && [text hasPrefix:@"> "]) range = NSMakeRange(2, range.length - 2);
    NSRange visible = [self visibleSelection:range];
    NSMutableIndexSet *remove = [NSMutableIndexSet indexSet];
    for (Span *span in _spans) {
        BOOL match = [key isEqual:span.key];
        if (match && contains(span.body, visible)) {
            NSRange prefix = NSMakeRange(span.range.location, span.body.location - span.range.location);
            if (color && [[text substringWithRange:prefix] isEqual:opening]) return;
            NSString *body = [text substringWithRange:span.body];
            NSRange selected = contains(span.body, range) ? range : span.body;
            selected.location = selected.location - prefix.length + (color ? opening.length : 0);
            NSString *value = color ? [NSString stringWithFormat:@"%@%@%@", opening, body, fence] : body;
            [self change:span.range to:value select:selected];
            return;
        }
        if (contains(span.body, range)) {
            if ([span.key isEqual:@"e"]) return;
            continue;
        }
        if (!NSIntersectionRange(span.range, range).length) continue;
        range = NSUnionRange(range, span.range);
        if (!match) continue;
        [remove addIndexesInRange:NSMakeRange(span.range.location, span.body.location - span.range.location)];
        [remove addIndexesInRange:NSMakeRange(NSMaxRange(span.body), NSMaxRange(span.range) - NSMaxRange(span.body))];
    }
    NSMutableString *body = [[text substringWithRange:range] mutableCopy];
    [remove enumerateRangesWithOptions:NSEnumerationReverse usingBlock:^(NSRange part, BOOL *stop) {
        (void)stop;
        [body deleteCharactersInRange:NSMakeRange(part.location - range.location, part.length)];
    }];
    if (!range.length && range.location >= opening.length && range.location + fence.length <= text.length &&
        [[text substringWithRange:NSMakeRange(range.location-opening.length, opening.length)] isEqual:opening] &&
        [[text substringWithRange:NSMakeRange(range.location, fence.length)] isEqual:fence]) {
        range = NSMakeRange(range.location-opening.length, opening.length + fence.length);
        [self change:range to:@"" select:NSMakeRange(range.location, 0)];
        return;
    }
    NSString *value = [NSString stringWithFormat:@"%@%@%@", opening, body, fence];
    [self change:range to:value select:NSMakeRange(range.location + opening.length, body.length)];
}

- (void)shortcut:(UIKeyCommand *)command { [self format:command.propertyList]; }

- (NSArray<UIKeyCommand *> *)keyCommands {
    return [(super.keyCommands ?: @[]) arrayByAddingObjectsFromArray:_shortcuts ?: @[]];
}

- (void)installToolbar {
    _shortcuts = [NSMutableArray array];
    _tools = [NSMutableDictionary dictionary];
    UIScrollView *bar = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 0, 320, 46)];
    bar.autoresizingMask = UIViewAutoresizingFlexibleWidth;
    bar.backgroundColor = UIColor.secondarySystemBackgroundColor;
    bar.showsHorizontalScrollIndicator = NO;
    __weak NodeEditor *editor = self;
    CGFloat x = 4;
    for (NSArray<NSString *> *item in @[@[@"b", @"Bold", @"bold"], @[@"i", @"Italic", @"italic"],
        @[@"u", @"Underline", @"underline"], @[@"s", @"Strikethrough", @"strikethrough"],
        @[@"h", @"Highlight", @"highlighter"], @[@"k", @"Link", @"link"], @[@"e", @"Code", @"chevron.left.forwardslash.chevron.right"],
        @[@"t", @"Tag", @"number"], @[@"p", @"Spoiler", @"eye.slash"], @[@"q", @"Quote", @"text.quote"],
        @[@"undo", @"Undo", @"arrow.uturn.backward"], @[@"redo", @"Redo", @"arrow.uturn.forward"],
        @[@"done", @"Done editing", @"keyboard.chevron.compact.down"]]) {
        NSString *key = item[0];
        UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
        _tools[key] = button;
        button.layer.cornerRadius = 10;
        button.clipsToBounds = YES;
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
        NSString *input = @{@"b":@"b", @"i":@"i", @"u":@"u", @"k":@"k", @"e":@"e", @"s":@"x", @"h":@"h", @"p":@"s"}[key];
        if (!input) continue;
        UIKeyModifierFlags modifiers = UIKeyModifierCommand;
        if ([@[@"s", @"h", @"p"] containsObject:key]) modifiers |= UIKeyModifierShift;
        UIKeyCommand *command = [UIKeyCommand commandWithTitle:item[1] image:nil action:@selector(shortcut:)
                                                       input:input modifierFlags:modifiers propertyList:key];
        command.discoverabilityTitle = item[1];
        command.wantsPriorityOverSystemBehavior = YES;
        [_shortcuts addObject:command];
    }
    bar.contentSize = CGSizeMake(x + 4, 46);
    self.inputAccessoryView = bar;
}
@end

#import "probe.h"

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
    editor.keyboardDismissMode = UIScrollViewKeyboardDismissModeInteractive;
    editor.font = [UIFont systemFontOfSize:17];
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
        [editor.bottomAnchor constraintLessThanOrEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor],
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
- (BOOL)textView:(NodeEditor *)editor shouldChangeTextInRange:(NSRange)range replacementText:(NSString *)text {
    return [editor allowChange:range replacement:text];
}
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
