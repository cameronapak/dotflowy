// ./run.sh --probe exercises the attached UITextView without reading or
// overwriting the simulator's clipboard. Normal launches never write a file.
static void runProbe(NodeEditor *editor) {
    NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/probe.txt"];
    void (^report)(NSString *) = ^(NSString *message) {
        [message writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    };
#define CHECK(condition) do { if (!(condition)) { report(@"FAIL: " #condition); return; } } while (0)
    NSString *sample = editor.text.copy;
    CHECK([editor becomeFirstResponder]);
    CHECK(!safeURL(@"javascript:alert(1)") && !safeURL(@"https://") && !safeURL(@"http://a/b)evil"));
    NSRange word = [sample rangeOfString:@"walk"];
    editor.selectedRange = word;
    [editor format:@"i"];
    CHECK([editor.text containsString:@"*walk*"]);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:sample] && NSEqualRanges(editor.selectedRange, word));
    [editor.undoManager redo];
    CHECK([editor.text containsString:@"*walk*"]);
    [editor.undoManager undo];
    [editor pasteString:@"https://example.org/a"];
    CHECK([editor.text containsString:@"[walk](https://example.org/a)"]);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:sample]);
    [editor pasteString:@"🌅"];
    CHECK(editor.selectedRange.location == word.location + 2);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:sample]);

    NSUInteger marker = [sample rangeOfString:@"**"].location;
    BOOL (^visible)(void) = ^BOOL{
        UIFont *font = [editor.textStorage attribute:NSFontAttributeName atIndex:marker effectiveRange:NULL];
        return font.pointSize > 1;
    };
    editor.selectedRange = [sample rangeOfString:@"quiet"];
    [editor navigate];
    CHECK(visible());
    editor.selectedRange = NSMakeRange(2, 0);
    [editor navigate];
    CHECK(visible());
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        editor.selectedRange = NSMakeRange(1, 0);
        [editor navigate];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 85 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            CHECK(visible());
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                CHECK(!visible() && editor.selectedRange.location == 1);
                editor.selectedRange = NSMakeRange(0, editor.text.length);
                [editor pasteString:@"> **Bold** *italic* ~under~ ~~strike~~ ==🟢green== `code` #tag [label](https://example.org) ||private||"];
                NSRange url = [editor.text rangeOfString:@"(https://example.org)"];
                editor.selectedRange = NSMakeRange(url.location, 0);
                [editor navigate];
                editor.selectedRange = NSMakeRange(url.location + 1, 0);
                [editor navigate];
                CHECK(editor.selectedRange.location == url.location + 1);
                UIFont *address = [editor.textStorage attribute:NSFontAttributeName atIndex:url.location effectiveRange:NULL];
                CHECK(address.pointSize == 17);
                editor.selectedRange = NSMakeRange(url.location + 2, 0);
                [editor navigate];
                CHECK(editor.selectedRange.location == NSMaxRange(url) - 1);
                editor.selectedRange = NSMakeRange(NSMaxRange(url) - 2, 0);
                [editor navigate];
                CHECK(editor.selectedRange.location == url.location + 1);
                editor.selectedRange = NSMakeRange(url.location + 1, url.length - 2);
                [editor pasteString:@"https://example.net/map"];
                CHECK([editor.text containsString:@"[label](https://example.net/map)"]);
                BOOL offersTag = NO;
                for (UIButton *button in editor.inputAccessoryView.subviews) {
                    if ([button isKindOfClass:UIButton.class] && [button.menu.children.firstObject.title isEqual:@"#tag"]) offersTag = YES;
                }
                CHECK(offersTag);
                [editor resignFirstResponder];
                CHECK([editor.accessibilityValue containsString:@"#tag"]);
                CHECK(![editor.accessibilityValue containsString:@"private"]);
                CHECK(![editor.accessibilityAttributedValue.string containsString:@"example.org"]);
                CHECK(![editor.accessibilityAttributedValue.string containsString:@"example.net"]);
                [editor becomeFirstResponder];
                editor.selectedRange = NSMakeRange([editor.text rangeOfString:@"label"].location, 0);
                [editor render];
                CHECK([editor.subviews filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"accessibilityLabel == 'Edit link'"]].count == 1);
                report(@"PASS: formatting, undo/redo, link and emoji paste, marker hold/fold, reading privacy");
            });
        });
    });
#undef CHECK
}
