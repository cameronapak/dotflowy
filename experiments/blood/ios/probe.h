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
    [editor pasteString:@"https://example.org/a_(b)"];
    CHECK([editor.text containsString:@"[walk](https://example.org/a_%28b%29)"]);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:sample]);
    [editor pasteString:@"🌅"];
    CHECK(editor.selectedRange.location == word.location + 2);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:sample]);

    void (^load)(NSString *) = ^(NSString *source) {
        editor.text = source;
        [editor render];
        [editor.undoManager removeAllActions];
    };
    UIButton *bold = nil;
    for (UIButton *button in editor.inputAccessoryView.subviews) {
        if ([button.accessibilityLabel isEqual:@"Bold"]) bold = button;
    }
    load(@"**one** and *two*");
    editor.selectedRange = NSMakeRange(0, editor.text.length);
    [editor navigate];
    CHECK([bold.accessibilityValue isEqual:@"Mixed"]);
    [editor format:@"b"];
    CHECK([editor.text isEqual:@"**one and *two***"] && bold.selected);
    [editor format:@"undo"];
    CHECK([editor.text isEqual:@"**one** and *two*"] && !bold.selected);
    load(@"***walk***");
    editor.selectedRange = NSMakeRange(5, 0);
    [editor navigate];
    CHECK(bold.selected);
    [editor format:@"b"];
    CHECK([editor.text isEqual:@"*walk*"] && editor.selectedRange.location == 3);
    load(@"> ***walk***");
    editor.selectedRange = NSMakeRange(0, editor.text.length);
    [editor navigate];
    CHECK(bold.selected);
    [editor format:@"b"];
    CHECK([editor.text isEqual:@"> *walk*"]);
    load(@"#outside");
    editor.selectedRange = NSMakeRange(2, 0);
    [editor navigate];
    [editor format:@"t"];
    CHECK([editor.text isEqual:@"outside"] && editor.selectedRange.location == 1);
    load(@"==🟢ab🌅cd==");
    editor.selectedRange = [editor.text rangeOfString:@"🌅"];
    [editor format:@"🟢"];
    CHECK([editor.text isEqual:@"==🟢ab🌅cd=="]);
    [editor format:@"🔴"];
    CHECK([editor.text isEqual:@"==🔴ab🌅cd=="] && NSEqualRanges(editor.selectedRange, NSMakeRange(6, 2)));
    [editor format:@"h"];
    CHECK([editor.text isEqual:@"ab🌅cd"] && NSEqualRanges(editor.selectedRange, NSMakeRange(2, 2)));
    load(@"[**walk**](https://example.org) next");
    NSString *linked = editor.text.copy;
    NSRange destination = [linked rangeOfString:@"https://example.org"];
    editor.selectedRange = NSMakeRange(destination.location, 0);
    [editor navigate];
    editor.selectedRange = NSMakeRange(destination.location, 1);
    [editor navigate];
    CHECK(NSEqualRanges(editor.selectedRange, destination));
    editor.selectedRange = NSMakeRange(NSMaxRange(destination), 0);
    [editor deleteBackward];
    CHECK([editor.text isEqual:@"**walk** next"] && editor.selectedRange.location == 8);
    [editor.undoManager undo];
    CHECK([editor.text isEqual:linked] && editor.selectedRange.location == NSMaxRange(destination));
    [editor setMarkedText:@"に" selectedRange:NSMakeRange(1, 0)];
    [editor unmarkText];
    CHECK([editor.text isEqual:linked]);
    load(@"**teh** next");
    UITextPosition *from = [editor positionFromPosition:editor.beginningOfDocument offset:2];
    UITextPosition *to = [editor positionFromPosition:from offset:3];
    [editor replaceRange:[editor textRangeFromPosition:from toPosition:to] withText:@"the"];
    CHECK([editor.text isEqual:@"**the** next"]);
    editor.selectedRange = NSMakeRange(2,3);
    [editor setMarkedText:@"にほ" selectedRange:NSMakeRange(2,0)];
    [editor setMarkedText:@"日本" selectedRange:NSMakeRange(2,0)];
    [editor unmarkText];
    CHECK([editor.text isEqual:@"**日本** next"] && editor.selectedRange.location == 4);
    load(@"");
    CHECK(editor.intrinsicContentSize.height >= 44);
    [editor setMarkedText:@"に" selectedRange:NSMakeRange(1, 0)];
    [editor format:@"b"];
    [editor pasteString:@"not committed"];
    CHECK(editor.markedTextRange && [editor.text isEqual:@"に"]);
    [editor unmarkText];
    [editor pasteString:@"🌅\r\nlong\u2028line"];
    CHECK([editor.text isEqual:@"に🌅 long line"]);
    [editor pasteString:[@"" stringByPaddingToLength:5000 withString:@" long content" startingAtIndex:0]];
    [editor.superview layoutIfNeeded];
    CHECK(editor.contentSize.height > editor.bounds.size.height && editor.selectedRange.location == editor.text.length);
    load(sample);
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
                editor.selectedRange = [editor.text rangeOfString:@"label"];
                [editor render];
                CHECK([editor.subviews filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"accessibilityLabel == 'Edit link'"]].count == 1);
                CHECK([[editor.accessibilityCustomActions valueForKey:@"name"] containsObject:@"Edit link"]);
                report(@"PASS: mixed and nested styles, colors, undo/redo, pencil selection and deletion, IME, paste, empty and long content, marker hold/fold, reading privacy");
            });
        });
    });
#undef CHECK
}
