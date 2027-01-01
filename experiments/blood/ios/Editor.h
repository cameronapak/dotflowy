#import "BloodApp.h"
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <QuickLook/QuickLook.h>
#import <ImageIO/ImageIO.h>
#import <libkern/OSByteOrder.h>

static NSString *AttachmentID(NSString *token) {
    NSString *path=[token componentsSeparatedByString:[token hasPrefix:@"!"]?@"](images/":@"](files/"].lastObject;
    return [path componentsSeparatedByCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@" )"]].firstObject;
}

static NSString *ImageWidth(NSString *token) {
    NSString *path=[token componentsSeparatedByString:@"](images/"].lastObject;
    NSArray *parts=[path componentsSeparatedByString:@"\""];
    return parts.count>1?[parts[1] componentsSeparatedByString:@" "].firstObject:@"60%";
}

static NSString *ImageName(NSString *alt,NSString *extension) {
    NSMutableCharacterSet *unsafe=NSCharacterSet.controlCharacterSet.mutableCopy;
    [unsafe addCharactersInString:@"/\\:"];
    NSString *name=[[[alt componentsSeparatedByCharactersInSet:unsafe] componentsJoinedByString:@" "] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if(!name.length || [name hasPrefix:@"."] || [name lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>220)name=@"Image";
    return [name stringByAppendingPathExtension:extension];
}

// Bound the decoded size before allocating pixels. Keep the original bytes for sharing.
static UIImage *ImagePreview(NSData *data,NSString *ext,CGSize *natural) {
    if(!data.length || !blood_ios_image_framed(data.bytes,data.length))return nil;
    CGImageSourceRef source=CGImageSourceCreateWithData((__bridge CFDataRef)data,NULL);
    if(!source)return nil;
    UIImage *image=nil;
    UTType *type=[UTType typeWithFilenameExtension:ext];
    if([type.identifier isEqual:(__bridge NSString *)CGImageSourceGetType(source)] && CGImageSourceGetStatus(source)==kCGImageStatusComplete && CGImageSourceGetCount(source)){
        NSDictionary *p=CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source,0,NULL));
        double w=[p[(id)kCGImagePropertyPixelWidth] doubleValue],h=[p[(id)kCGImagePropertyPixelHeight] doubleValue];
        if(w>0 && h>0 && w*h<=40000000){
            NSDictionary *settings=@{(id)kCGImageSourceCreateThumbnailFromImageAlways:@YES,(id)kCGImageSourceCreateThumbnailWithTransform:@YES,(id)kCGImageSourceThumbnailMaxPixelSize:@1200,(id)kCGImageSourceShouldCacheImmediately:@YES};
            CGImageRef frame=CGImageSourceCreateThumbnailAtIndex(source,0,(__bridge CFDictionaryRef)settings);
            if(frame && CGImageSourceGetStatusAtIndex(source,0)==kCGImageStatusComplete){
                image=[UIImage imageWithCGImage:frame];
                if(natural)*natural=[p[(id)kCGImagePropertyOrientation] intValue]>=5?CGSizeMake(h,w):CGSizeMake(w,h);
            }
            if(frame)CGImageRelease(frame);
        }
    }
    CFRelease(source);return image;
}

static UIFont *ScriptFont(CGFloat points) {
    UIFontDescriptor *fallback = [UIFontDescriptor fontDescriptorWithName:@"DotflowyScribble-Regular" size:points];
    UIFontDescriptor *font = [UIFontDescriptor fontDescriptorWithName:@"RedactedScript-Regular" size:points];
    return [UIFont fontWithDescriptor:[font fontDescriptorByAddingAttributes:@{UIFontDescriptorCascadeListAttribute:@[fallback]}] size:points];
}

static UIColor *InlineRGB(uint32_t rgb) {
    return [UIColor colorWithRed:(rgb>>16)/255.0 green:((rgb>>8)&255)/255.0 blue:(rgb&255)/255.0 alpha:1];
}

// UIKit resolves these colors as the window changes appearance. Keep the
// text storage, selection, marked input and scroll position intact.
static UIColor *Palette(uint32_t light,uint32_t dark) {
    return [UIColor colorWithDynamicProvider:^UIColor *(UITraitCollection *traits){
        return InlineRGB(traits.userInterfaceStyle==UIUserInterfaceStyleDark?dark:light);
    }];
}
static UIColor *PageColor(void){return Palette(0xf8f8f8,0x171717);}
static UIColor *DetailInk(void){return Palette(0x656565,0xb5b5b5);}
static UIColor *AccentInk(void){return Palette(0x2d4e78,0xa1c7f8);}
static UIColor *WarningInk(void){return Palette(0x913e06,0xffa858);}
static UIColor *TagInk(uint32_t index){return Palette(blood_ios_tag(index,true),blood_ios_tag(index,false));}
// The pointer outline uses desktop spacing. Keep the full touch target on iOS.
static const CGFloat RowMinimum = TARGET_OS_MACCATALYST ? 36 : 44;
static const CGFloat RowPadding = TARGET_OS_MACCATALYST ? 4 : 8;
static const CGFloat DotSize = TARGET_OS_MACCATALYST ? 6 : 8;
static CGFloat RowCenter(CGFloat size){
    if(TARGET_OS_MACCATALYST)return RowPadding+size*(size>24?.64:.88);
    return MAX(RowMinimum/2,RowPadding+size*.63);
}
static UIFont *ReadingFont(void){
    NSInteger size=[NSUserDefaults.standardUserDefaults integerForKey:@"ReadingSize"];
    CGFloat points=[UIFontMetrics.defaultMetrics scaledValueForValue:size==15 || size==19 ? size : 17];
    return [UIFont fontWithName:@"Geist-Regular" size:points] ?: [UIFont systemFontOfSize:points];
}

@interface InlineLayout : NSLayoutManager <NSLayoutManagerDelegate>
@property(nonatomic,weak) UITextView *slide;
@property(nonatomic) NSRange highlightPreview;
@property(nonatomic,strong) UIColor *previewFill;
@end
@implementation InlineLayout
- (BOOL)layoutManager:(NSLayoutManager *)manager shouldBreakLineByWordBeforeCharacterAtIndex:(NSUInteger)index {
    // Don't strand the highlighter on the preceding line. TextKit can still
    // break a word that won't fit even on an empty line.
    return index>=manager.textStorage.length || ![manager.textStorage attribute:@"KeepPen" atIndex:index effectiveRange:nil];
}
- (void)fillBackgroundRectArray:(const CGRect *)rects count:(NSUInteger)count forCharacterRange:(NSRange)range color:(UIColor *)color {
    unsigned flags = range.location < self.textStorage.length ? [[self.textStorage attribute:@"InlineStyle" atIndex:range.location effectiveRange:nil] unsignedIntValue] : 0;
    if (!flags) { [super fillBackgroundRectArray:rects count:count forCharacterRange:range color:color]; return; }
    BOOL tag = flags&8192;
    CGFloat size = ReadingFont().pointSize;
    CGFloat inset = blood_ios_inset(flags,size);
    if ((flags&16) && !(flags&16384) && self.previewFill && NSLocationInRange(range.location,self.highlightPreview)) color=self.previewFill;
    [color setFill];
    for (NSUInteger i=0;i<count;i++) {
        CGRect rect = CGRectOffset(CGRectInset(rects[i],-inset,tag?2:1.5),0,2);
        if (self.slide && range.length && NSMaxRange(range)<=self.textStorage.length) {
            // TextKit extends a wrapped background through the unused end of
            // the line. Slides also reserve trailing space outside the chip.
            NSTextContainer *box=self.textContainers.firstObject;
            UIEdgeInsets margins=self.slide.textContainerInset;
            CGPoint point=CGPointMake(CGRectGetMidX(rects[i])-margins.left,CGRectGetMidY(rects[i])-margins.top);
            NSUInteger glyph=[self glyphIndexForPoint:point inTextContainer:box];
            NSRange line;
            CGRect used=[self lineFragmentUsedRectForGlyphAtIndex:glyph effectiveRange:&line];
            CGRect bounds=CGRectOffset(CGRectInset(used,-inset,0),margins.left,margins.top);
            if(CGRectIntersectsRect(rect,bounds)){
                CGRect clipped=CGRectIntersection(rect,bounds);
                rect.origin.x=clipped.origin.x;rect.size.width=clipped.size.width;
            }
            NSUInteger last=NSMaxRange(range)-1;
            if(NSLocationInRange([self glyphIndexForCharacterAtIndex:last],line) && i+1==count){
                CGFloat gap=[[self.textStorage attribute:NSKernAttributeName atIndex:last effectiveRange:nil] doubleValue];
                if(rect.size.width>gap+2*inset)rect.size.width-=gap;
            }
        }else if (tag && i+1==count) rect.size.width -= inset;
        UIRectCorner corners=UIRectCornerAllCorners;
        if(tag && !self.slide){
            // Wrapped pieces share one outline. Round only the two ends,
            // keeping the continuation edges inside the text container.
            NSRange token;
            [self.textStorage attribute:@"TokenAction" atIndex:range.location effectiveRange:&token];
            if(i || range.location>token.location)corners&=~(UIRectCornerTopLeft|UIRectCornerBottomLeft);
            if(i+1<count || NSMaxRange(range)<NSMaxRange(token))corners&=~(UIRectCornerTopRight|UIRectCornerBottomRight);
            rect=CGRectIntersection(rect,CGRectMake(1,rect.origin.y,self.textContainers.firstObject.size.width-2,rect.size.height));
            if(CGRectIsNull(rect))continue;
        }
        CGFloat radius=tag?rect.size.height/2:size*.25;
        UIBezierPath *path=[UIBezierPath bezierPathWithRoundedRect:rect byRoundingCorners:corners cornerRadii:CGSizeMake(radius,radius)];
        [path fill];
        if (tag) {
            UIColor *ring=[self.textStorage attribute:@"FilteredTag" atIndex:range.location effectiveRange:nil];
            [(ring?:[UIColor.labelColor colorWithAlphaComponent:.15]) setStroke];
            path.lineWidth=ring?1.8:1;[path stroke];
        }
    }
}
@end

// System keyboard shortcuts and the accessory bar must consume the same
// transaction. Otherwise UIKit replays an inverse edit as fresh typing.
@interface OutlineUndo : NSUndoManager
@property(nonatomic,copy) uint32_t (^history)(void);
@property(nonatomic,copy) void (^performEdit)(uint32_t);
@end
@implementation OutlineUndo
- (BOOL)canUndo { return (self.history()&1)!=0; }
- (BOOL)canRedo { return (self.history()&2)!=0; }
- (void)undo { self.performEdit(9); }
- (void)redo { self.performEdit(10); }
@end

@interface NodeText : UITextView <UITextPasteDelegate>
@property(nonatomic) BOOL pageTitle;
@property(nonatomic) BOOL completed;
@property(nonatomic) BOOL muted;
@property(nonatomic) uint32_t mirror, slot;
@property(nonatomic,strong) OutlineUndo *outlineUndo;
@property(nonatomic,copy) BOOL (^pasteURL)(NSString *, NSRange, NSString *);
@property(nonatomic,copy) void (^joinPrevious)(void);
@property(nonatomic,copy) BOOL (^splitEdge)(NSUInteger);
@property(nonatomic,copy) BOOL (^pasteOutline)(NSString *);
@property(nonatomic,copy) BOOL (^pasteMarkdown)(NSString *,NSRange,BOOL);
@property(nonatomic,copy) BOOL (^isLocalLink)(NSString *);
@property(nonatomic) BOOL pasting;
@property(nonatomic,strong) UIView *gutter;
@end
@implementation NodeText
- (NSUndoManager *)undoManager { return self.outlineUndo ?: [super undoManager]; }
- (CGRect)caretRectForPosition:(UITextPosition *)position {
    CGRect rect = [super caretRectForPosition:position];
    // At the end of a folded URL, keep the caret in the pencil's padding
    // rather than painting it on the closing parenthesis.
    NSInteger at=[self offsetFromPosition:self.beginningOfDocument toPosition:position];
    if(at>0 && at<self.textStorage.length && [self.textStorage.string characterAtIndex:at]==')' &&
       [self.textStorage attribute:@"FoldedURL" atIndex:at-1 effectiveRange:nil])rect.origin.x-=3;
    CGFloat height = ReadingFont().lineHeight*(self.pageTitle?1.25:1);
    if (!CGRectIsNull(rect) && rect.size.height < height) {
        rect.origin.y = CGRectGetMaxY(rect)-height;
        rect.size.height = height;
    }
    return rect;
}
- (void)layoutSubviews {
    [super layoutSubviews];
    BOOL quote = [self.text hasPrefix:@"> "];
    CGFloat h = MIN(self.bounds.size.height,self.contentSize.height)-self.textContainerInset.top-self.textContainerInset.bottom;
    CGFloat y = self.frame.origin.y+self.textContainerInset.top;
    self.gutter.frame = quote ? CGRectMake(self.frame.origin.x-10,y+3,3,MAX(3,h-6)) : CGRectMake(self.frame.origin.x-13,y+8,9,9);
    self.gutter.layer.cornerRadius = quote ? 1.5 : 4.5;
    self.gutter.backgroundColor = quote ? UIColor.systemGrayColor : [UIColor colorWithWhite:.68 alpha:1];
}
- (BOOL)unquote:(BOOL)enter {
    NSRange r = self.selectedRange;
    if (self.markedTextRange || r.location > 2 || r.length) return NO;
    NSData *src = [self.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    if (!blood_ios_unquote(src.bytes,src.length/2,r.location,NSMaxRange(r),enter)) return NO;
    [self.undoManager beginUndoGrouping];
    self.selectedRange = NSMakeRange(0,2);
    [super deleteBackward];
    [self.undoManager endUndoGrouping];
    return YES;
}
- (void)deleteBackward {
    if ([self unquote:NO]) return;
    NSRange r=self.selectedRange;
    if (self.joinPrevious && !self.markedTextRange && !r.length && (!r.location || (self.splitEdge && self.splitEdge(r.location)))) { self.joinPrevious(); return; }
    [super deleteBackward];
}
- (void)textPasteConfigurationSupporting:(id<UITextPasteConfigurationSupporting>)view transformPasteItem:(id<UITextPasteItem>)item {
    NSItemProvider *provider = item.itemProvider;
    if (self.selectedRange.length || self.markedTextRange || ![provider canLoadObjectOfClass:NSAttributedString.class]) { [item setDefaultResult]; return; }
    [provider loadObjectOfClass:NSAttributedString.class completionHandler:^(id<NSItemProviderReading> object, NSError *error){
        NSAttributedString *s = (NSAttributedString *)object;
        NSRange run = NSMakeRange(0,0);
        id link = s.length ? [s attribute:NSLinkAttributeName atIndex:0 longestEffectiveRange:&run inRange:NSMakeRange(0,s.length)] : nil;
        if (!link || run.length != s.length) { [item setDefaultResult]; return; }
        // HTML fragments without a charset may be decoded as Windows-1252.
        // Use the clipboard's Unicode representation for the visible title.
        [provider loadObjectOfClass:NSString.class completionHandler:^(id<NSItemProviderReading> value, NSError *failure){
            NSString *plain = (NSString *)value;
            if (!plain.length) { [item setAttributedStringResult:s]; return; }
            if ([plain.lowercaseString hasPrefix:@"http://"] || [plain.lowercaseString hasPrefix:@"https://"]) { [item setStringResult:plain]; return; }
            [item setAttributedStringResult:[[NSAttributedString alloc] initWithString:plain attributes:@{NSLinkAttributeName:link}]];
        }];
    }];
}
- (UITextRange *)textPasteConfigurationSupporting:(id<UITextPasteConfigurationSupporting>)view performPasteOfAttributedString:(NSAttributedString *)string toRange:(UITextRange *)target {
    if (target.isEmpty && string.length && !self.markedTextRange) {
        NSRange run = NSMakeRange(0,0);
        NSString *href = [[string attribute:NSLinkAttributeName atIndex:0 longestEffectiveRange:&run inRange:NSMakeRange(0,string.length)] description];
        NSString *label = [string.string stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (href.length && label.length && ![label containsString:@"\n"] && [label isEqualToString:[[string.string substringWithRange:run] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]] &&
            self.pasteURL(href,NSMakeRange([self offsetFromPosition:self.beginningOfDocument toPosition:target.start],0),label)) {
            return self.selectedTextRange;
        }
    }
    return [self pasteText:string.string toRange:target literal:NO];
}
- (UITextRange *)pasteText:(NSString *)s toRange:(UITextRange *)target literal:(BOOL)literal {
    if (!target || !s.length) return nil;
    NSRange r = NSMakeRange([self offsetFromPosition:self.beginningOfDocument toPosition:target.start], [self offsetFromPosition:target.start toPosition:target.end]);
    s = [[s stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"] stringByReplacingOccurrencesOfString:@"\r" withString:@"\n"];
    if ([s hasSuffix:@"\n"]) s = [s substringToIndex:s.length-1];
    if (!s.length) return nil;
    if(self.pasteMarkdown && !self.markedTextRange && [s containsString:@"\n"] && self.pasteMarkdown(s,r,literal))return self.selectedTextRange;
    if (!literal && self.isLocalLink && !self.markedTextRange && s.length==36 && [s hasPrefix:@"[[n_local"] && [s hasSuffix:@"]]"] &&
        self.text.length-r.length+s.length<16384 && (r.location<2 || ![[self.text substringWithRange:NSMakeRange(r.location-2,2)] isEqual:@"]]"]) &&
        (NSMaxRange(r)==self.text.length || [self.text rangeOfCharacterFromSet:NSCharacterSet.alphanumericCharacterSet options:NSAnchoredSearch range:NSMakeRange(NSMaxRange(r),self.text.length-NSMaxRange(r))].location==NSMaxRange(r)) &&
        self.isLocalLink([s substringWithRange:NSMakeRange(2,32)])) s=[s stringByAppendingString:@" "];
    if (!literal && self.pasteOutline && !self.markedTextRange && !r.length && r.location==self.text.length &&
        ([s hasPrefix:@"- "] || [s hasPrefix:@"* [x] "] || [s containsString:@"\n"])) {
        self.pasteOutline(s); return self.selectedTextRange;
    }
    if (!literal && !self.markedTextRange && ![s containsString:@"\n"]) {
        NSString *candidate = [s stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (self.pasteURL(candidate,r,nil)) return self.selectedTextRange;
    }
    self.pasting=YES;
    [self replaceRange:target withText:s];
    self.pasting=NO;
    // TextKit can scroll against an estimated height before a long paste wraps.
    // Finish layout once after paste, not on every keystroke or selection change.
    NSRange pasted = self.selectedRange;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.isFirstResponder || self.markedTextRange || pasted.length ||
            pasted.location == NSNotFound || !NSEqualRanges(self.selectedRange,pasted)) return;
        [self.layoutManager ensureLayoutForTextContainer:self.textContainer];
        [self layoutIfNeeded];
        CGRect caret = [self caretRectForPosition:self.selectedTextRange.end];
        [self scrollRectToVisible:CGRectInset(caret,0,-self.textContainerInset.bottom) animated:NO];
    });
    return self.selectedTextRange;
}
@end

@interface LinkPencil : UIButton
@property(nonatomic) NSRange destination;
@property(nonatomic) uint32_t linkedRow;
@property(nonatomic) uint32_t task;
@property(nonatomic) BOOL noteLink;
@property(nonatomic) BOOL fileRow;
@property(nonatomic) CGFloat reservedWidth;
@property(nonatomic,strong) UILongPressGestureRecognizer *hold;
@end
@implementation LinkPencil
- (BOOL)pointInside:(CGPoint)p withEvent:(UIEvent *)event {
    if(self.tag==6)return CGRectContainsPoint(CGRectInset(self.bounds,-2,-9),p);
    if(self.task && p.x<0 && p.x>=-8 && p.y>=0 && p.y<self.bounds.size.height)return YES;
    return [super pointInside:p withEvent:event];
}
- (void)placeAt:(CGRect)rect offset:(CGFloat)offset {
    CGFloat h=self.tag>=30?MAX(22,ceil(self.titleLabel.font.lineHeight)+3):22;
    if(self.fileRow)h=MAX(44,h);
    if(self.tag==10)h=MAX(22,MIN(44,ceil(rect.size.height)+4));
    CGFloat y=CGRectGetMidY(rect)-h/2;
    if(self.noteLink)y+=round(self.titleLabel.font.pointSize/10);
    self.frame=CGRectMake(rect.origin.x+offset+1,y,self.reservedWidth-2,h);
}
@end

static NSURL *PlayerAddress(NSData *source) {
    uint8_t address[2048];
    uint32_t length=source.length?blood_ios_embed(source.bytes,source.length/2,address,sizeof address):0;
    return length?[NSURL URLWithString:[[NSString alloc] initWithBytes:address length:length encoding:NSUTF8StringEncoding]]:nil;
}
static NSString *PlayerName(NSURL *url) {
    return url.host?@{@"www.youtube.com":@"YouTube",@"player.vimeo.com":@"Vimeo",@"open.spotify.com":@"Spotify",@"x.com":@"X"}[url.host]:nil;
}
static UIButton *SheetAction(NSString *title, NSString *icon, BOOL primary, void (^run)(void)) {
    UIButtonConfiguration *config = primary ? UIButtonConfiguration.filledButtonConfiguration : UIButtonConfiguration.grayButtonConfiguration;
    if (@available(iOS 26.0,*)) config = primary ? UIButtonConfiguration.prominentGlassButtonConfiguration : UIButtonConfiguration.glassButtonConfiguration;
    if(primary){config.baseBackgroundColor=InlineRGB(0x075eb8);config.baseForegroundColor=UIColor.whiteColor;}
    config.cornerStyle = UIButtonConfigurationCornerStyleCapsule;
    config.preferredSymbolConfigurationForImage = [UIImageSymbolConfiguration configurationWithPointSize:18 weight:UIImageSymbolWeightMedium];
    if (icon) config.image = [UIImage systemImageNamed:icon]; else config.title = title;
    UIButton *button = [UIButton buttonWithConfiguration:config primaryAction:[UIAction actionWithHandler:^(UIAction *a){ run(); }]];
    button.maximumContentSizeCategory = UIContentSizeCategoryExtraExtraLarge;
    button.showsLargeContentViewer = YES;
    button.largeContentTitle = title;
    [button addInteraction:[UILargeContentViewerInteraction new]];
    button.accessibilityLabel = title;
    [button.heightAnchor constraintEqualToConstant:44].active = YES;
    if (icon) [button.widthAnchor constraintEqualToConstant:44].active = YES;
    return button;
}

static UIButton *ImageAction(NSString *title,NSString *symbol,void (^run)(void)) {
    UIButton *action=SheetAction(title,nil,NO,run);
    UIButtonConfiguration *row=UIButtonConfiguration.plainButtonConfiguration;
    row.title=title;row.image=[UIImage systemImageNamed:symbol];row.imagePadding=12;
    row.baseForegroundColor=UIColor.labelColor;action.tintColor=UIColor.labelColor;
    action.configuration=row;action.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
    return action;
}

#import "MovePicker.h"
#import "LocalBook.h"
#import "Recovery.h"
#import "Find.h"
#import "QuickAdd.h"
#import "Presentation.h"
#import "Focus.h"
#import "Plugins.h"
#import "SyncLab.h"
@interface DaySelection : UICalendarSelectionSingleDate
@property(nonatomic,copy) void (^choose)(NSDate *);
@end
@implementation DaySelection
@end

typedef NS_ENUM(NSUInteger, ReceiptAction) { Notice, CopiedLink, CopiedMarkdown, ViewNotice, Moved, Mirrored, Deleted, Bookmarked, Restored, ReturnedToTrash, RemovedAttachment, Attached, Captured, Reflected, Regrouped, Protected, Unprotected, Reordered, ReviewSync, CompletionChanged, StyleChanged };
typedef NS_ENUM(NSUInteger, SelectionMove) { MoveToEdge, ChangeLevel, MoveOneStep };
@interface Editor : BloodViewController <UITextViewDelegate, UIGestureRecognizerDelegate, UISheetPresentationControllerDelegate, UICalendarViewDelegate, UICalendarSelectionSingleDateDelegate, UIDocumentPickerDelegate, QLPreviewControllerDataSource, QLPreviewControllerDelegate>
@property(nonatomic,copy) NSString *requestedFile;
@end

static void RenderRuns(Editor *self, NodeText *field, NSMutableArray<LinkPencil *> *chips, const uint16_t *styles);

@implementation Editor {
    LocalBook *local;
    NSString *originalFile;
    UIButton *saveStatus,*copyMenu,*undoMove;
    UILabel *restoreDestination;
    UIView *receiptPanel;
    NSArray<NSLayoutConstraint *> *stackedReceipt,*inlineReceipt;
    NSLayoutConstraint *statusEdge,*moveEdge,*statusHeight;
    UIMenu *sharedMenu;
    NSTimer *watchTimer;
#if TARGET_OS_SIMULATOR
    LabWatch *watch;
#endif
    UIButton *labCapture;
    __weak UIDocumentPickerViewController *attachmentPicker;
    NSURL *previewFile;
    NSCache<NSString *,UIImage *> *imageCache;
    uint32_t attachmentRow;
    NSRange attachmentRange;
    sqlite3_int64 attachmentRevision;
    NSLayoutConstraint *statusTop,*statusBottom;
    NodeText *field;
    NSMutableArray<LinkPencil *> *chips;
    NSMutableDictionary<NSString *,NSNumber *> *tagColors;
    NSString *sampleTitle;
    BOOL scribble;
    UILabel *scriptTitle;
    UIButton *player;
    NSURL *playerURL;
    uint64_t bookHandle;
    BOOL snapshotMode,labCopy;
    uint32_t activeRow, activeMirror, mirrorSlot;
    NSData *mirrorPath;
    NSMutableDictionary<NSNumber *,NSNumber *> *expandedMirrors;
    uint32_t rootKey, scope[4], backlinkCount, appendAnchor;
    uint32_t emptyDay, redoDay, stripDay;
    NSInteger weekOffset;
    BOOL weekNotice;
    UIView *weekStrip;
    NSMutableArray<NSDictionary *> *trail;
    NSMutableArray<NSNumber *> *stars, *recent;
    UIButton *backButton, *pathButton, *moreButton, *calendarButton, *spotlightButton;
    NSNumber *receiptKey;
    NSString *receipt;
    ReceiptAction receiptAction;
    NSUInteger receiptGeneration;
    UIPanGestureRecognizer *backGesture, *rowSwipe;
    __weak UIView *swipeTarget;
    UIView *swipeSlot, *swipeImage;
    NSTimeInterval swipeStart;
    CGPoint swipeOrigin;
    NSData *swipeSelection;
    BOOL swipeArmed;
    uint32_t swipeKey;
    NSLayoutConstraint *pageTop,*pageBottom,*readingBottom,*selectionBottom,*receiptBottom;
    uint32_t focusState[11], focusMinutes, focusDay;
    NSString *focusSourceID, *focusPlaceID, *focusSessionID, *focusSubject;
    uint32_t focusPlace;
    FocusAudio *focusAudio;
    AVAudioPlayer *focusChime;
    NSString *reflection;
    BOOL overtime;
    UIButton *timerButton;
    NSTimer *ticker;
    __weak UIAlertController *clockPanel;
    UIScrollView *paper;
    UILayoutGuide *readingColumn;
    NSMutableArray<UIView *> *lines;
    NSString *storedText;
    NSRange beforeText;
    BOOL switching,attachmentAction;
    NSArray<NSNumber *> *visibleKeys;
    NSMutableData *rowIndex;
    NSString *outlineQuery;
    NSData *projection;
    NSData *openBranches;
    NSArray<UIAction *> *filterRecovery;
    BOOL retainedEditor;
    uint32_t matchCount,hiddenMatches;
    NSMutableArray *savedFilters;
    BOOL hideCompleted;
    BOOL spotlight, tappingRow;
    uint32_t returningRow;
    UIButton *queryButton,*findButton,*pinFilter,*showHidden;
    NSLayoutConstraint *queryTop,*queryHeight;
    UIStackView *queryBar,*queryRow;
    NSData *completedRows,*ordinals;
    NSMutableDictionary<NSNumber *,NSNumber *> *heights;
    CGFloat windowTop, measuredWidth, measuredHeight, spotlightPad;
    BOOL layingOut;
    uint32_t anchorKey, edgeKey, selectionTarget, typingKind;
    BOOL selectionFromEditor;
    UIStackView *selectionTools, *selectionDock, *pageTools, *selectionButtons, *arrangeButtons;
    UILabel *selectionCount;
    NSData *selectedBranches;
    UILabel *selectionHint,*selectionReason;
    UIButton *selectionComplete,*selectionMove,*copySelection;
    UIButton *selectionUndo,*selectionRedo;
    NSUInteger selectionMoves,selectionRedos;
    NSData *cutToken;
    UILongPressGestureRecognizer *pickup;
    uint32_t picked, destination, placement;
    CGPoint startPoint;
    UILabel *movingRows;
    UIView *dropLine;
    NSTimer *edgeScroll;
    NSUInteger maxUnits;
    UIControl *tagBackdrop;
    void (^cancelHighlight)(void);
    UIStackView *bar;
    UIView *capsule;
    UIView *divider;
    NSLayoutConstraint *barWidth;
    BOOL painting;
    NSRange tappedWord;
    BOOL secondTap;
    uint32_t previous, raw, disabledPlugins;
    UIScrollView *commands;
    UIView *commandBackdrop;
    __weak UIView *rowFlash;
    __weak UIPresentationController *insertionCalendar;
    NSArray<UIButton *> *matches;
    uint32_t suggestions[25];
    uint32_t slashOrder[32];
    NSArray<NSString *> *tagMatches;
    NSString *suggestionSource;
    uint32_t suggestionRow;
    NSRange suggestionRange;
    NSInteger choice;
    uint64_t mask;
    NSData *lastSource, *lastStyles;
    NSTimer *foldTimer, *previewTimer;
    CGFloat editorHeight;
    CADisplayLink *motion;
    NSMutableIndexSet *moving;
    CFTimeInterval motionStart;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    BOOL home = ![NSUserDefaults.standardUserDefaults objectForKey:@"Pilot"];
    BOOL outline = home || [NSUserDefaults.standardUserDefaults boolForKey:@"Pilot"];
    disabledPlugins = [[NSUserDefaults standardUserDefaults] integerForKey:@"DisabledPlugins"];
    if([NSUserDefaults.standardUserDefaults boolForKey:@"DisableEmbeds"])disabledPlugins|=EmbedsOff;
    // Only the editable overlay needs to shrink. Resizing the Metal backing
    // surface during keyboard animation stretches the previous frame.
    for (NSLayoutConstraint *c in self.view.constraints) {
        if (c.secondItem != self.view.keyboardLayoutGuide || c.firstAttribute != NSLayoutAttributeBottom) continue;
        UIView *surface = c.firstItem;
        if(outline)surface.hidden=YES;
        c.active = NO;
        [surface.bottomAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.bottomAnchor].active = YES;
    }
    // BloodSurface paints its superview behind the safe area on each frame.
    // Give the native editor its own paper, including below the home indicator.
    if(outline){
        UIView *backdrop=[[UIView alloc] initWithFrame:self.view.bounds];
        backdrop.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
        backdrop.backgroundColor=PageColor(); backdrop.userInteractionEnabled=NO;
        [self.view addSubview:backdrop];
    }
    NSTextStorage *storage = [NSTextStorage new];
    InlineLayout *layout = [InlineLayout new];
    layout.delegate=layout;
    [storage addLayoutManager:layout];
    NSTextContainer *container = [[NSTextContainer alloc] initWithSize:CGSizeMake(0,CGFLOAT_MAX)];
    container.widthTracksTextView = YES;
    [layout addTextContainer:container];
    field = [[NodeText alloc] initWithFrame:CGRectZero textContainer:container];
    field.gutter = [UIView new];
    field.gutter.userInteractionEnabled = NO;
    [self.view addSubview:field.gutter];
    __weak Editor *weakSelf = self;
    field.pasteDelegate = field;
    field.smartInsertDeleteType = UITextSmartInsertDeleteTypeNo;
    // Smart substitutions can rewrite quotes inside an attachment title
    // after paste, once the title is already a single caret stop.
    field.smartQuotesType = UITextSmartQuotesTypeNo;
    field.smartDashesType = UITextSmartDashesTypeNo;
    field.pasteURL = ^BOOL(NSString *url, NSRange r, NSString *label){
        Editor *owner = weakSelf;
        if (!owner || (!label && !r.length && !(owner->disabledPlugins&EmbedsOff))) return NO;
        NSURL *address = [NSURL URLWithString:url];
        NSString *scheme = address.scheme.lowercaseString;
        if (!address.host.length || ![@[@"http",@"https"] containsObject:scheme] ||
            [url rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound) return NO;
        if (url.length>2048 || label.length>2048) {
            if (!r.length) return NO;
            [owner showReceipt:@"Link too long. Nothing changed." key:nil];
            return YES;
        }
        NSString *href = [url stringByReplacingCharactersInRange:NSMakeRange(0,scheme.length) withString:scheme];
        [owner apply:r.length ? 6 : 9 range:r url:href label:label ?: (r.length ? @"" : url)];
        return YES;
    };
    chips = [NSMutableArray array];
    field.backgroundColor = UIColor.clearColor;
    field.tintColor = AccentInk();
    field.accessibilityLabel = @"Bullet";
    UITapGestureRecognizer *doubleTap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(restoreWord:)];
    doubleTap.numberOfTapsRequired = 2;
    doubleTap.cancelsTouchesInView = NO;
    doubleTap.delegate = self;
    [field addGestureRecognizer:doubleTap];
    tagColors = [NSMutableDictionary dictionary];
    sampleTitle = @"Packing list";
    UITapGestureRecognizer *tap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(inlineAction:)];
    tap.cancelsTouchesInView = NO;
    tap.delegate = self;
    [tap requireGestureRecognizerToFail:doubleTap];
    [field addGestureRecognizer:tap];
    field.font = ReadingFont();
    field.text = @"Pack the **telescope** ==tonight== and bring the *star chart* for our walk up the hill. 🌙 #trips";
    if (outline) {
        NSInteger count=[NSUserDefaults.standardUserDefaults integerForKey:@"Scale"];
        if(home){
            field.text=@"";
            NSData *uuid=[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSASCIIStringEncoding];
            bookHandle=blood_ios_blank_outline(uuid.bytes,uuid.length,(uint64_t)(NSDate.date.timeIntervalSince1970*1000));
        }else{
        field.text = @"Meet at dusk [[2027-01-12 19:30]]\nPack the **telescope** #trips\nBring ==🟢both maps== and a flashlight.\n[Map.pdf](files/12345678-1234-1234-1234-123456789012.pdf \"42\")\nRead John 3:16\nSee [[n_ab_12]]\n![Trail](images/12345678-1234-1234-1234-123456789012.png \"60% 720x405\")";
        tagColors[@"#trips"] = @4;
        NSData *initial = [field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        bookHandle = blood_ios_book(initial.bytes,initial.length/2);
        if (count>5 && count<=10000) {
            if ([NSUserDefaults.standardUserDefaults boolForKey:@"Messy"]) blood_ios_seed_messy(bookHandle,(uint32_t)count);
            else blood_ios_seed_rows(bookHandle,(uint32_t)count);
        }
        }
        maxUnits = 16384;
        activeRow = 1;
        BOOL litany=!home && [NSUserDefaults.standardUserDefaults boolForKey:@"Litany"] && blood_ios_seed_litany(bookHandle);
        if(home || [NSUserDefaults.standardUserDefaults boolForKey:@"Local"]){
            local=[LocalBook new];
            NSString *name=home?@"Home.sqlite":[NSString stringWithFormat:@"Outline-%ld-%d.sqlite",(long)(count>5&&count<=10000?count:5),[NSUserDefaults.standardUserDefaults boolForKey:@"Messy"]];
            if(litany)name=[@"Litany-" stringByAppendingString:name];
            originalFile=name;
            NSString *lastKey=[name stringByAppendingString:@".lastCopy"];
            NSString *last=[NSUserDefaults.standardUserDefaults stringForKey:lastKey];
            if(!self.requestedFile && IsOutlineCopy(name,last))self.requestedFile=last;
            uint64_t restored=[local open:self.requestedFile?:name seed:self.requestedFile?0:bookHandle];
            if(self.requestedFile || !restored)blood_ios_drop_book(bookHandle);
            bookHandle=restored;
            if(restored && !local.locked){
                if([local.name isEqual:name])[NSUserDefaults.standardUserDefaults removeObjectForKey:lastKey];
                else [NSUserDefaults.standardUserDefaults setObject:local.name forKey:lastKey];
            }
            if(!restored){
                UIButton *error=[UIButton buttonWithType:UIButtonTypeSystem]; error.frame=self.view.bounds;
                [error setTitle:[local.status stringByAppendingString:@"\nRecovery Center"] forState:UIControlStateNormal];
                error.titleLabel.numberOfLines=0; error.titleLabel.textAlignment=NSTextAlignmentCenter;
                [error addTarget:self action:@selector(openRecovery) forControlEvents:UIControlEventTouchUpInside];
                [self.view addSubview:error]; return;
            }
        }
    }
    field.delegate = self;
    field.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:field];
    // Keep the toolbar, rows and recovery actions aligned as a window resizes.
    UILayoutGuide *screen = self.view.safeAreaLayoutGuide;
    UILayoutGuide *safe = readingColumn = [UILayoutGuide new];
    [self.view addLayoutGuide:safe];
    NSLayoutConstraint *fill = [safe.widthAnchor constraintEqualToAnchor:screen.widthAnchor];
    fill.priority = UILayoutPriorityRequired - 1;
    [NSLayoutConstraint activateConstraints:@[
        [safe.topAnchor constraintEqualToAnchor:screen.topAnchor],
        [safe.bottomAnchor constraintEqualToAnchor:screen.bottomAnchor],
        [safe.centerXAnchor constraintEqualToAnchor:screen.centerXAnchor],
        [safe.widthAnchor constraintLessThanOrEqualToAnchor:screen.widthAnchor],
        [safe.widthAnchor constraintLessThanOrEqualToConstant:760], fill
    ]];
    if (bookHandle) {
        storedText=field.text.copy;
        paper=[UIScrollView new]; paper.translatesAutoresizingMaskIntoConstraints=NO;
        paper.backgroundColor=PageColor(); paper.keyboardDismissMode=UIScrollViewKeyboardDismissModeInteractive;
        paper.alwaysBounceVertical=YES; lines=[NSMutableArray array];
        paper.delegate=self; heights=[NSMutableDictionary dictionary];
        expandedMirrors=[NSMutableDictionary dictionary];
        pickup=[[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(holdBullet:)];
        snapshotMode=blood_ios_row_policy(bookHandle,0)!=0;
        labCopy=snapshotMode && ([NSUserDefaults.standardUserDefaults stringForKey:[local.name stringByAppendingString:@".labBase"]] || [NSUserDefaults.standardUserDefaults boolForKey:[local.name stringByAppendingString:@".retired"]]);
        if(snapshotMode && local && !labCopy){
            [tagColors removeAllObjects];
            NSDictionary *saved=[NSUserDefaults.standardUserDefaults dictionaryForKey:[local.name stringByAppendingString:@".tagColors"]];
            for(NSString *name in saved)if([saved[name] isKindOfClass:NSNumber.class] && [saved[name] unsignedIntegerValue]<10)tagColors[name]=saved[name];
        }
        pickup.enabled=!snapshotMode;
        pickup.delegate=self; pickup.minimumPressDuration=.38;
        [paper addGestureRecognizer:pickup];
        hideCompleted=[NSUserDefaults.standardUserDefaults boolForKey:@"HideCompleted"];
        spotlight=[NSUserDefaults.standardUserDefaults boolForKey:@"Spotlight"];
        [self indexRows];
        // Scroll from either margin without widening the text column. Keep
        // the toolbar and command list outside this gesture's view hierarchy.
        UIView *viewport=[UIView new];
        viewport.translatesAutoresizingMaskIntoConstraints=NO;
        [self.view addSubview:viewport];
        [viewport addSubview:paper];
        [viewport addGestureRecognizer:paper.panGestureRecognizer];
        if(snapshotMode && !labCopy){
            rowSwipe=[[UIPanGestureRecognizer alloc] initWithTarget:self action:@selector(swipeBranch:)];
            rowSwipe.allowedTouchTypes=@[@(UITouchTypeDirect)];
            rowSwipe.maximumNumberOfTouches=1;rowSwipe.delegate=self;
            [viewport addGestureRecognizer:rowSwipe];
            [paper.panGestureRecognizer requireGestureRecognizerToFail:rowSwipe];
        }
        [NSLayoutConstraint activateConstraints:@[
            [viewport.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
            [viewport.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
            [viewport.topAnchor constraintEqualToAnchor:paper.topAnchor],
            [viewport.bottomAnchor constraintEqualToAnchor:paper.bottomAnchor]
        ]];
        pageTop=[paper.topAnchor constraintEqualToAnchor:safe.topAnchor constant:61];
        pageBottom=[paper.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor];
        // After interactive dismissal UIKit can retain the accessory's 64pt
        // frame in its keyboard guide. Reading must use the full screen.
        readingBottom=[paper.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor];
        readingBottom.priority=UILayoutPriorityRequired-1;
        [NSLayoutConstraint activateConstraints:@[pageTop,[paper.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],[paper.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor],readingBottom]];
        field.translatesAutoresizingMaskIntoConstraints=YES; field.scrollEnabled=NO;
        [paper addSubview:field.gutter]; [paper addSubview:field];
        if(!labCopy)field.joinPrevious=^{ [weakSelf change:8]; };
#if TARGET_OS_SIMULATOR
        else field.joinPrevious=^{
            Editor *e=weakSelf;
            if(!e || e->activeMirror || e->outlineQuery || e->activeRow==e->rootKey || ![e canQueueStructure])return;
            // Backspace can retract an unsent Return, never a submitted row.
            NSDictionary *step=[e->local.lab[@"steps"] lastObject];
            if([step[@"kind"] isEqual:@"split"] && [step[@"id"] isEqual:PhysicalID(e->bookHandle,e->activeRow)] &&
               [e->field.text isEqual:e->storedText] && blood_ios_split_edge(e->bookHandle,e->activeRow,0))[e change:9];
        };
#endif
        if(snapshotMode && !labCopy)field.splitEdge=^BOOL(NSUInteger offset){
            Editor *e=weakSelf;
            return e && e->activeRow!=e->rootKey && blood_ios_split_edge(e->bookHandle,e->activeRow,(uint32_t)offset);
        };
        if(!snapshotMode){
            field.pasteOutline=^BOOL(NSString *text){ Editor *e=weakSelf;return e && e->activeRow && [e blockAction:3 text:text]; };
        }else if(!labCopy){
            field.pasteMarkdown=^BOOL(NSString *text,NSRange r,BOOL literal){return [weakSelf pasteMarkdown:text range:r literal:literal];};
        }
        field.isLocalLink=^BOOL(NSString *key){ return [weakSelf linkedKey:key]!=0; };
        OutlineUndo *history=[OutlineUndo new];
        history.history=^uint32_t{ return [weakSelf availableHistory]; };
        history.performEdit=^(uint32_t op){ [weakSelf change:op]; };
        [history disableUndoRegistration];
        field.outlineUndo=history;
    } else [NSLayoutConstraint activateConstraints:@[
        [field.topAnchor constraintEqualToAnchor:safe.topAnchor constant:87],
        [field.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:41],
        [field.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-59],
        [field.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor]
    ]];
    field.textContainerInset = UIEdgeInsetsMake(RowPadding,4,RowPadding,0);
    UIView *accessory = [[UIView alloc] initWithFrame:CGRectMake(0,0,390,64)];
    accessory.autoresizingMask = UIViewAutoresizingFlexibleWidth;
    capsule = [UIView new];
    capsule.translatesAutoresizingMaskIntoConstraints = NO;
    capsule.backgroundColor = Palette(0xffffff,0x2c2c2c);
    capsule.layer.cornerRadius = 27;
    capsule.layer.borderWidth = .5;
    capsule.layer.borderColor = UIColor.separatorColor.CGColor;
    capsule.layer.shadowOpacity = .24;
    capsule.layer.shadowRadius = 8;
    capsule.layer.shadowOffset = CGSizeMake(0,3);
    UIView *controls = capsule;
    if (@available(iOS 26.0,*)) {
        UIVisualEffectView *glass = [[UIVisualEffectView alloc] initWithEffect:[UIGlassEffect effectWithStyle:UIGlassEffectStyleRegular]];
        glass.cornerConfiguration = [UICornerConfiguration capsuleConfiguration];
        glass.translatesAutoresizingMaskIntoConstraints = NO;
        capsule = glass;
        controls = glass.contentView;
    }
    [accessory addSubview:capsule];
    bar = [UIStackView new];
    bar.translatesAutoresizingMaskIntoConstraints = NO;
    bar.distribution = UIStackViewDistributionFillEqually;
    [controls addSubview:bar];
    barWidth = [capsule.widthAnchor constraintEqualToConstant:164];
    barWidth.priority = 999;
    [NSLayoutConstraint activateConstraints:@[barWidth,
        [capsule.widthAnchor constraintLessThanOrEqualToAnchor:accessory.widthAnchor constant:-14],
        [capsule.heightAnchor constraintEqualToConstant:54],
        [capsule.centerXAnchor constraintEqualToAnchor:accessory.centerXAnchor],
        [capsule.centerYAnchor constraintEqualToAnchor:accessory.centerYAnchor],
        [bar.leadingAnchor constraintEqualToAnchor:capsule.leadingAnchor constant:5],
        [bar.trailingAnchor constraintEqualToAnchor:capsule.trailingAnchor constant:-5],
        [bar.centerYAnchor constraintEqualToAnchor:capsule.centerYAnchor],
        [bar.heightAnchor constraintEqualToConstant:44]]];
    NSArray *icons = @[@"bold",@"italic",@"strikethrough",@"underline",@"highlighter",@"eye.slash",@"link",@"arrow.uturn.backward",@"arrow.uturn.forward",@"decrease.indent",@"increase.indent",@"checkmark.circle",@"keyboard.chevron.compact.down",@"slash.circle",@"checklist"];
    NSArray *labels = @[@"Bold",@"Italic",@"Strikethrough",@"Underline",@"Highlight",@"Spoiler",@"Link",@"Undo",@"Redo",@"Outdent",@"Indent",@"Complete",@"Done",@"Command menu",@"Select bullets"];
    for (NSInteger i=0; i<icons.count; i++) {
        UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
        button.tag = i;
        button.accessibilityLabel = labels[i];
        button.layer.cornerRadius = 22;
        if(i==13){
            [button setTitle:@"/" forState:UIControlStateNormal];
            button.titleLabel.font=[UIFont systemFontOfSize:22 weight:UIFontWeightRegular];
        }else [button setImage:[UIImage systemImageNamed:icons[i] withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:17 weight:UIImageSymbolWeightLight]] forState:UIControlStateNormal];
        [button addTarget:self action:@selector(command:) forControlEvents:UIControlEventTouchUpInside];
        if(i>12)[bar insertArrangedSubview:button atIndex:i-1];else [bar addArrangedSubview:button];
    }
    divider = [UIView new];
    divider.userInteractionEnabled = NO;
    divider.backgroundColor = UIColor.separatorColor;
    divider.translatesAutoresizingMaskIntoConstraints = NO;
    [controls addSubview:divider];
    [NSLayoutConstraint activateConstraints:@[[divider.centerXAnchor constraintEqualToAnchor:capsule.centerXAnchor],[divider.centerYAnchor constraintEqualToAnchor:capsule.centerYAnchor],[divider.widthAnchor constraintEqualToConstant:.5],[divider.heightAnchor constraintEqualToConstant:23]]];
    field.inputAccessoryView = accessory;
    commandBackdrop=[UIView new];
    commandBackdrop.backgroundColor=PageColor();
    commandBackdrop.hidden=YES;
    [self.view addSubview:commandBackdrop];
    commands = [UIScrollView new];
    commands.delegate=self;
    commands.backgroundColor = Palette(0xffffff,0x2c2c2c);
    commands.layer.cornerRadius = 16;
    commands.layer.borderWidth=1/self.traitCollection.displayScale;
    commands.layer.borderColor=UIColor.separatorColor.CGColor;
    commands.hidden = YES;
    [self.view addSubview:commands];
    NSArray *styles=@[@"Bullet",@"To-do",@"Paragraph",@"Numbered list",@"Link to node",@"Date",@"Tag",
        @"Move…",@"Mirror to…",@"Move up",@"Move down",@"Move to top",@"Move to bottom",@"Collapse",@"Expand",@"Zoom in",@"Select",@"Lock…",@"Delete…",@"Send to Today",@"Mirror to Today"];
    NSArray *symbols=@[@"list.bullet",@"checkmark.square",@"text.alignleft",@"list.number",@"point.3.connected.trianglepath.dotted",@"calendar",@"tag",
        @"folder",@"square.on.square",@"arrow.up",@"arrow.down",@"arrow.up.to.line",@"arrow.down.to.line",@"chevron.down",@"chevron.right",@"arrow.up.left.and.arrow.down.right",@"checkmark.circle",@"lock",@"trash",@"calendar.badge.plus",@"calendar.badge.clock"];
    for (NSInteger i=0;i<8+styles.count;i++) {
        UIButtonConfiguration *config = UIButtonConfiguration.plainButtonConfiguration;
        config.title=i>=8?styles[i-8]:i==7?@"Quote":labels[i];
        config.image=[UIImage systemImageNamed:i>=8?symbols[i-8]:i==7?@"text.quote":icons[i]];
        config.imagePadding = MAX(8,36-config.image.size.width);
        UIButton *item=[UIButton buttonWithConfiguration:config primaryAction:nil];
        item.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraExtraLarge;
        item.tag = i+20;
        item.contentHorizontalAlignment = UIControlContentHorizontalAlignmentLeft;
        item.layer.cornerRadius = 10;
        [item addTarget:self action:@selector(pick:) forControlEvents:UIControlEventTouchUpInside];
        [commands addSubview:item];
    }
    [self installNotebook];
    if(local){
        [self loadRow:visibleKeys.firstObject.unsignedIntValue selection:NSMakeRange(0,0)];
        saveStatus=[UIButton buttonWithType:UIButtonTypeSystem];
        saveStatus.translatesAutoresizingMaskIntoConstraints=NO;
        saveStatus.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraLarge;
        saveStatus.titleLabel.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:14] maximumPointSize:20];
        saveStatus.titleLabel.lineBreakMode=NSLineBreakByTruncatingMiddle;
        [saveStatus addTarget:self action:@selector(statusTapped) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:saveStatus];
        statusTop=[saveStatus.bottomAnchor constraintEqualToAnchor:paper.topAnchor];
        statusBottom=[saveStatus.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor constant:-10];
        undoMove=SheetAction(@"Undo",nil,NO,^{
            Editor *e=weakSelf;if(!e||e->undoMove.hidden)return;
            [e change:e->receiptAction==ReturnedToTrash?10:9];[e showActiveRow];
        });
        undoMove.accessibilityLabel=@"Undo move";
        [undoMove setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        undoMove.translatesAutoresizingMaskIntoConstraints=NO;undoMove.hidden=YES;
        [self.view addSubview:undoMove];
        restoreDestination=[UILabel new];restoreDestination.hidden=YES;
        restoreDestination.translatesAutoresizingMaskIntoConstraints=NO;
        restoreDestination.numberOfLines=2;restoreDestination.textAlignment=NSTextAlignmentNatural;
        restoreDestination.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
        restoreDestination.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityLarge;
        restoreDestination.adjustsFontForContentSizeCategory=YES;
        [self.view addSubview:restoreDestination];
        receiptPanel=[UIView new];receiptPanel.hidden=YES;receiptPanel.translatesAutoresizingMaskIntoConstraints=NO;
        receiptPanel.backgroundColor=UIColor.secondarySystemBackgroundColor;receiptPanel.layer.cornerRadius=24;
        [self.view insertSubview:receiptPanel belowSubview:saveStatus];
        receiptBottom=[paper.bottomAnchor constraintEqualToAnchor:receiptPanel.topAnchor constant:-8];
        stackedReceipt=@[
            [restoreDestination.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-24],
            [restoreDestination.bottomAnchor constraintEqualToAnchor:saveStatus.topAnchor constant:-8],
            [receiptPanel.topAnchor constraintEqualToAnchor:restoreDestination.topAnchor constant:-12]];
        inlineReceipt=@[
            [restoreDestination.trailingAnchor constraintEqualToAnchor:saveStatus.leadingAnchor constant:-8],
            [restoreDestination.centerYAnchor constraintEqualToAnchor:saveStatus.centerYAnchor],
            [receiptPanel.topAnchor constraintEqualToAnchor:saveStatus.topAnchor constant:-8]];
        [NSLayoutConstraint activateConstraints:stackedReceipt];
        [NSLayoutConstraint activateConstraints:@[
            [restoreDestination.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:24],
            [receiptPanel.bottomAnchor constraintEqualToAnchor:saveStatus.bottomAnchor constant:8],
            [receiptPanel.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:8],
            [receiptPanel.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-8]]];
        statusEdge=[saveStatus.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-20];
        moveEdge=[saveStatus.trailingAnchor constraintEqualToAnchor:undoMove.leadingAnchor constant:-8];
        statusHeight=[saveStatus.heightAnchor constraintEqualToConstant:44];
        [NSLayoutConstraint activateConstraints:@[[saveStatus.leadingAnchor constraintGreaterThanOrEqualToAnchor:safe.leadingAnchor constant:16],statusEdge,statusHeight,[undoMove.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],[undoMove.centerYAnchor constraintEqualToAnchor:saveStatus.centerYAnchor]]];
        if(![local.name isEqual:originalFile] && !local.locked){
            UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
            NSString *title=CopyTitle(local.name);
            config.title=[(snapshotMode?@"Local copy · ":@"Restored copy · ") stringByAppendingString:title];
#if TARGET_OS_SIMULATOR
            NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
            BOOL retired=[prefs boolForKey:[local.name stringByAppendingString:@".retired"]];
            if(retired||[title hasPrefix:@"Local edits · "]||[title hasPrefix:@"Before sync"])config.title=@"Local only · Edits won’t sync";
            BOOL linked=[prefs boolForKey:@"SyncLab"] && [prefs stringForKey:[local.name stringByAppendingString:@".labBase"]];
            if(linked)config.title=@"Shared test outline";
#endif
            config.titleLineBreakMode=NSLineBreakByTruncatingMiddle;
            config.image=[UIImage systemImageNamed:@"chevron.down" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:11 weight:UIImageSymbolWeightSemibold]];
            config.imagePlacement=NSDirectionalRectEdgeTrailing;config.imagePadding=6;
            config.baseForegroundColor=DetailInk();
            config.titleTextAttributesTransformer=^NSDictionary *(NSDictionary *input){
                return @{NSFontAttributeName:[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:14] maximumPointSize:20]};
            };
            copyMenu=[UIButton buttonWithConfiguration:config primaryAction:nil];
            copyMenu.translatesAutoresizingMaskIntoConstraints=NO;
            copyMenu.showsMenuAsPrimaryAction=YES;
            copyMenu.menu=[UIMenu menuWithChildren:@[
                [UIAction actionWithTitle:@"Back to original" image:[UIImage systemImageNamed:@"arrow.uturn.backward"] identifier:nil handler:^(UIAction *a){
                    Editor *e=weakSelf;if(!e || e->field.markedTextRange)return;
                    [e->field resignFirstResponder];[e storeRow];[e switchToFile:e->originalFile];
                }],
                [UIAction actionWithTitle:@"Recovery Center" image:[UIImage systemImageNamed:@"clock.arrow.circlepath"] identifier:nil handler:^(UIAction *a){[weakSelf openRecovery];}]
            ]];
#if TARGET_OS_SIMULATOR
            NSString *reviewKey=[originalFile stringByAppendingString:@".labReviews"];
            NSArray *reviews=[prefs arrayForKey:reviewKey];
            if(linked){
                UIAction *sync=[UIAction actionWithTitle:@"Sync test outline" image:[UIImage systemImageNamed:@"arrow.triangle.2.circlepath"] identifier:nil handler:^(UIAction *a){[weakSelf openLab];}];
                sharedMenu=[UIMenu menuWithChildren:[@[sync] arrayByAddingObjectsFromArray:copyMenu.menu.children]];
                copyMenu.menu=sharedMenu;
                watch=[LabWatch new];
                watchTimer=[NSTimer scheduledTimerWithTimeInterval:5 repeats:YES block:^(NSTimer *timer){[weakSelf checkPeer];}];
                dispatch_async(dispatch_get_main_queue(),^{[weakSelf checkPeer];});
                if(local.lab[@"attempt"] || [local.lab[@"steps"] count] || [prefs boolForKey:[local.name stringByAppendingString:@".pendingSync"]])[self markPendingSync];
                else [self showReviews:reviews];
            }else if(retired)[self showLocalReview];
#endif
            [self.view addSubview:copyMenu];
            [NSLayoutConstraint activateConstraints:@[[copyMenu.leadingAnchor constraintGreaterThanOrEqualToAnchor:safe.leadingAnchor constant:16],[copyMenu.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],[copyMenu.heightAnchor constraintEqualToConstant:44],[copyMenu.bottomAnchor constraintEqualToAnchor:paper.topAnchor]]];
        }
        [self updateStatus];
        if(local.locked){[field resignFirstResponder]; field.editable=NO; pickup.enabled=NO; pageTools.hidden=YES; field.userInteractionEnabled=NO;}
        else if(!(disabledPlugins&FocusOff))[self restoreFocus];
    }
    [self refresh];
}
- (void)updateStatus {
    BOOL retry=local.unsaved;
    NSDictionary *savedDraft=!local.locked&&!retry?[NSUserDefaults.standardUserDefaults dictionaryForKey:[local.name stringByAppendingString:@".draft"]]:nil;
    BOOL draft=savedDraft!=nil;
    BOOL copy=![local.name isEqual:originalFile];
    NSString *title=local.locked||retry?local.status:draft?@"Draft not added · Review":receipt?:@"Saved locally";
    if([savedDraft[@"recovered"] boolValue])title=@"Recovered draft · Review";
    else if(copy && (local.locked||retry||draft))title=[(snapshotMode?@"Local copy · ":@"Restored copy · ") stringByAppendingString:title];
    saveStatus.accessibilityLabel=title;
    saveStatus.accessibilityHint=retry?@"Retry saving":draft?@"Review Quick add draft":receiptKey?@"Open destination":@"Open Recovery Center";
    saveStatus.hidden=!local.locked && !retry && !draft && !receipt;
    copyMenu.hidden=retry||draft||local.locked||selectedBranches;
    BOOL compactSelection=selectedBranches && UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory);
    selectionHint.hidden=!selectedBranches||retry||draft||local.locked||compactSelection;
    selectionDock.hidden=!selectedBranches||retry||draft||local.locked||receipt;
    // Shrink the scroll viewport before squeezing out the refusal reason.
    readingBottom.priority=selectionDock.hidden?UILayoutPriorityRequired-1:UILayoutPriorityDefaultHigh-1;
    selectionBottom.active=!selectionDock.hidden;
    BOOL floating=receipt&&!retry&&!draft&&!local.locked;
    BOOL copied=floating&&(receiptAction==CopiedLink||receiptAction==CopiedMarkdown);
    BOOL filtered=floating&&receiptAction==ViewNotice;
    BOOL review=floating && receiptAction==ReviewSync;
    BOOL moved=floating&&receiptAction!=Notice&&!copied&&!filtered&&!review;
    BOOL redo=floating&&receiptAction==ReturnedToTrash;
    BOOL trash=floating&&(receiptAction==Deleted||redo);
    BOOL refused=review || (floating&&snapshotMode&&!labCopy&&!receiptKey&&!moved&&!copied&&!filtered);
    BOOL location=floating && snapshotMode && receiptKey && receiptAction==Notice;
    BOOL captured=floating && (receiptAction==Captured || receiptAction==Reflected);
    BOOL hasDestination=location || captured || (floating && (trash || receiptAction==Restored || receiptAction==Mirrored || receiptAction==Moved));
    receiptPanel.hidden=restoreDestination.hidden=!hasDestination;
    if(hasDestination){
        restoreDestination.text=title;title=trash?@"View Trash":@"Show";
        if(location && !blood_ios_lock_owner(bookHandle,receiptKey.unsignedIntValue))title=@"Open source";
        if(captured)title=@"Go there";
        saveStatus.accessibilityLabel=location||trash||captured?title:receiptAction==Mirrored?@"Show mirror":receiptAction==Moved?@"Show moved bullet":@"Show restored bullet";
    }
    undoMove.accessibilityLabel=receiptAction==Bookmarked?@"Undo bookmark change":receiptAction==Restored?@"Undo restore":receiptAction==Mirrored?@"Undo mirror":trash?@"Undo deletion":@"Undo move";
    if(redo)undoMove.accessibilityLabel=@"Redo restore";
    NSString *historyTitle=redo?@"Redo":@"Undo";
    if(![undoMove.configuration.title isEqual:historyTitle]){
        UIButtonConfiguration *history=undoMove.configuration;history.title=historyTitle;
        undoMove.configuration=history;undoMove.largeContentTitle=historyTitle;
    }
    if(floating && receiptAction==RemovedAttachment){undoMove.accessibilityLabel=@"Undo removal";saveStatus.accessibilityHint=@"Dismiss";}
    if(floating && receiptAction==Attached){undoMove.accessibilityLabel=@"Undo attachment";saveStatus.accessibilityHint=@"Dismiss";}
    if(floating && receiptAction==Regrouped){undoMove.accessibilityLabel=@"Undo week change";saveStatus.accessibilityHint=@"Dismiss";}
    if(floating && receiptAction==CompletionChanged){undoMove.accessibilityLabel=@"Undo completion change";saveStatus.accessibilityHint=@"Dismiss";}
    if(floating && receiptAction==StyleChanged){undoMove.accessibilityLabel=@"Undo style change";saveStatus.accessibilityHint=@"Dismiss";}
    if(floating && receiptAction==Reordered)saveStatus.accessibilityHint=@"Dismiss";
    if(floating && (receiptAction==Protected||receiptAction==Unprotected)){
        undoMove.accessibilityLabel=receiptAction==Protected?@"Undo lock":@"Undo unlock";
        saveStatus.accessibilityHint=@"Dismiss";
    }
    if(captured)undoMove.accessibilityLabel=receiptAction==Reflected?@"Undo reflection":@"Undo Quick add";
    if(floating && receiptAction==Bookmarked)saveStatus.accessibilityHint=@"Dismiss";
    if(trash)saveStatus.accessibilityHint=@"Review Trash";
    if(refused||copied||filtered)saveStatus.accessibilityHint=@"Dismiss";
    if(review)saveStatus.accessibilityHint=@"Review sync";
    CGFloat width=readingColumn.layoutFrame.size.width;
    BOOL compact=hasDestination && (receiptAction==Moved || receiptAction==Mirrored) &&
        !UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory) &&
        restoreDestination.intrinsicContentSize.width+undoMove.intrinsicContentSize.width+150<=width;
    if(inlineReceipt.firstObject.active!=compact){
        [NSLayoutConstraint deactivateConstraints:compact?stackedReceipt:inlineReceipt];
        [NSLayoutConstraint activateConstraints:compact?inlineReceipt:stackedReceipt];
    }
    // Scroll behind the home indicator, but keep the floating Undo controls
    // and any open keyboard above it. The final row has 36pt of trailing space.
    self.view.keyboardLayoutGuide.usesBottomSafeArea=floating;
    UIFont *statusFont=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:14] maximumPointSize:20];
    BOOL summary=floating && (receiptAction==StyleChanged || receiptAction==CompletionChanged);
    CGFloat textWidth=MAX(100,width-40-undoMove.intrinsicContentSize.width-60);
    CGFloat textHeight=summary?[title boundingRectWithSize:CGSizeMake(textWidth,CGFLOAT_MAX) options:NSStringDrawingUsesLineFragmentOrigin attributes:@{NSFontAttributeName:statusFont} context:nil].size.height:0;
    statusHeight.constant=refused?62:MAX(44,ceil(textHeight)+16);
    pageBottom.constant=floating?-14-statusHeight.constant:0;
    statusTop.active=NO;statusBottom.active=NO;
    [self pinToKeyboard:floating || field.isFirstResponder];
    undoMove.hidden=!moved;
    statusEdge.active=NO;moveEdge.active=NO;
    (moved?moveEdge:statusEdge).active=YES;
    queryTop.constant=timerButton.hidden?55:105;
    CGFloat filterHeight=queryHeight.constant+(!showHidden.hidden && showHidden.superview==queryBar?44:0);
    pageTop.constant=(!copy && (saveStatus.hidden||floating)?61:105)+(timerButton.hidden?0:50)+(outlineQuery?filterHeight+6:0);
    (floating?statusBottom:statusTop).active=YES;
    UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
    if(floating){
        config=UIButtonConfiguration.grayButtonConfiguration;
        if(@available(iOS 26,*))config=UIButtonConfiguration.glassButtonConfiguration;
    }
    config.contentInsets=NSDirectionalEdgeInsetsMake(0,14,0,14);
    config.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    if(hasDestination)config.title=title;
    else config.attributedTitle=[[NSAttributedString alloc] initWithString:title attributes:@{NSFontAttributeName:statusFont}];
    config.titleLineBreakMode=refused||summary?NSLineBreakByWordWrapping:NSLineBreakByTruncatingMiddle;
    config.imagePadding=6;config.preferredSymbolConfigurationForImage=[UIImageSymbolConfiguration configurationWithPointSize:14];
    config.image=[UIImage systemImageNamed:draft?@"square.and.pencil":moved?@"folder":floating?(snapshotMode&&receiptKey?@"lock":@"checkmark.circle"):@"clock.arrow.circlepath"];
    if(trash)config.image=[UIImage systemImageNamed:@"trash"];
    if(copied)config.image=[UIImage systemImageNamed:receiptAction==CopiedLink?@"link":@"doc.on.doc"];
    if(floating && receiptAction==Regrouped)config.image=[UIImage systemImageNamed:@"calendar"];
    if(floating && receiptAction==CompletionChanged)config.image=[UIImage systemImageNamed:@"checkmark.circle"];
    if(floating && receiptAction==StyleChanged)config.image=[UIImage systemImageNamed:@"textformat"];
    if(floating && receiptAction==Reordered)config.image=[UIImage systemImageNamed:@"arrow.up.arrow.down"];
    if(floating && receiptAction==Bookmarked)config.image=[UIImage systemImageNamed:@"bookmark"];
    if(floating && (receiptAction==Protected||receiptAction==Unprotected))config.image=[UIImage systemImageNamed:receiptAction==Protected?@"lock":@"lock.open"];
    if(floating && (receiptAction==Attached||receiptAction==RemovedAttachment))config.image=[UIImage systemImageNamed:@"paperclip"];
    if(hasDestination && !trash)config.image=nil;
    if(refused)config.image=[UIImage systemImageNamed:@"exclamationmark.circle"];
    config.baseForegroundColor=retry||local.locked||draft||refused?WarningInk():floating?UIColor.labelColor:UIColor.secondaryLabelColor;
    saveStatus.configuration=config;
    saveStatus.titleLabel.numberOfLines=summary?0:refused?2:1;
}
- (void)statusTapped {
    if(local.locked||local.unsaved){[self openRecovery];return;}
    if([NSUserDefaults.standardUserDefaults dictionaryForKey:[local.name stringByAppendingString:@".draft"]]){[self capture];return;}
#if TARGET_OS_SIMULATOR
    if(receipt && receiptAction==ReviewSync){[self clearReceipt];[self openLab];return;}
#endif
    if(receipt && (receiptAction==CopiedLink||receiptAction==CopiedMarkdown||receiptAction==RemovedAttachment||receiptAction==Attached||receiptAction==Regrouped||receiptAction==Reordered)){[self clearReceipt];return;}
    if(receipt && snapshotMode && !labCopy && !receiptKey){if(receiptAction==Deleted||receiptAction==ReturnedToTrash)[self reviewTrash];else [self clearReceipt];return;}
    if(receiptKey){
        uint32_t key=receiptKey.unsignedIntValue,info[4];
        if(receiptAction==Moved || receiptAction==Restored || receiptAction==Mirrored || receiptAction==Captured || receiptAction==Reflected){
            if(blood_ios_scope(bookHandle,key,info,4)){
                if(receiptAction!=Moved && blood_ios_mirror_source(bookHandle,key) && !expandedMirrors[@(key)])expandedMirrors[@(key)]=@8;
                if(info[3]==rootKey && !emptyDay){
                    [self visitRow:key];[self showActiveRow];[self highlightRow];
                }else [self openBranch:info[3] query:nil here:NO source:key places:0 backlinks:NO];
            }
        }else [self openBranch:key query:nil here:NO];
        [self clearReceipt];return;
    }
    [self openRecovery];
}
- (void)clearReceipt {
    receiptAction=Notice;receipt=nil;receiptKey=nil;if(local)[self updateStatus];
}
- (void)showReceipt:(NSString *)message key:(NSNumber *)key {
    [self showReceipt:message key:key action:Notice];
}
- (void)showReceipt:(NSString *)message key:(NSNumber *)key action:(ReceiptAction)action {
    receiptAction=action;
    NSUInteger generation=++receiptGeneration;
    receiptKey=key; receipt=message; [self updateStatus];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,message);
    __weak Editor *owner=self;
    int seconds=UIAccessibilityIsVoiceOverRunning()||UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)?20:8;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,seconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        Editor *editor=owner;if(editor && editor->receipt && editor->receiptGeneration==generation)[editor clearReceipt];
    });
}
- (void)switchToFile:(NSString *)file {
    if(local.unsaved || field.markedTextRange)return;
    Editor *next=[[Editor alloc] initWithSnapshotURL:[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:@"note"]]];
    next.requestedFile=file;
    self.view.window.rootViewController=next;
}
- (void)openRecovery {
    if(field.markedTextRange || self.presentedViewController)return;
    if(local.unsaved){[self saveOutline];return;}
    if(bookHandle && !local.locked){[field resignFirstResponder];[self storeRow];if(local.unsaved)return;}
    RecoveryCenter *center=[[RecoveryCenter alloc] initWithStore:local original:originalFile];
    __weak Editor *owner=self;
    center.openFile=^(NSString *file){
        Editor *e=owner;if(!e || e->local.unsaved)return;
        [e dismissViewControllerAnimated:YES completion:^{[e switchToFile:file];}];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:center];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)saveOutline {
    if(!local || local.locked)return;
    if(receiptAction!=Notice)[self clearReceipt];
    [local save:bookHandle]; [self updateStatus];
}
- (void)trashBranch:(uint32_t)key confirm:(BOOL)confirm {
    if(!snapshotMode||labCopy||local.locked||field.markedTextRange||self.presentedViewController)return;
    [self storeRow];
    if(local.unsaved){[self showReceipt:@"Save changes before moving to Trash" key:nil];return;}
    uint32_t zoom=rootKey,range[4];
    BOOL mirror=blood_ios_mirror_source(bookHandle,key)!=0;
    NSRange r=activeRow==key?field.selectedRange:NSMakeRange(0,0);
    uint32_t check[4]={r.location,NSMaxRange(r),0,0};
    if(!blood_ios_scope(bookHandle,key,range,4))return;
    if(range[1]-range[0]>=30){[self showReceipt:@"Choose fewer than 30 bullets" key:nil];return;}
    const uint32_t *indices=rowIndex.bytes;
    BOOL bookmarked=NO;
    for(uint32_t i=range[0];i<range[1];i++)if([stars containsObject:@(indices[i*4])])bookmarked=YES;
    if(!blood_ios_delete(bookHandle,key,zoom,false,check,4)){
        NSString *reason=@"Check for links, locks or shared bullets";
        if(!mirror && blood_ios_occurrences(bookHandle,key)>1)reason=@"Other locations still use this source";
        else if(range[1]-range[0]==rowIndex.length/16)reason=@"Keep at least one bullet in this copy";
        else if(range[1]<rowIndex.length/16 && indices[range[1]*4+1]==range[2] && (blood_ios_row_policy(bookHandle,indices[range[1]*4])&2))reason=@"The next bullet is locked";
        [self showReceipt:reason key:nil];return;
    }
    NSUInteger count=range[1]-range[0];
    NSString *parent=mirror?QuickAddPreview([self titleForKey:range[3]],42):nil;
    NSString *name=QuickAddPreview([self titleForKey:key],44);
    NSString *title=[NSString stringWithFormat:@"Move “%@” to Trash?",name.length?name:@"Untitled"];
    NSString *detail=count>1?[NSString stringWithFormat:@"All %lu bullets, including folded notes, will move to Trash in this copy.",(unsigned long)count]:@"You can restore this bullet from Trash.";
    if(mirror){
        title=@"Remove this mirror?";
        detail=[NSString stringWithFormat:@"Only the mirror of “%@” in “%@” moves to Trash. The original and other mirrors stay where they are.",name,parent];
    }
    if(bookmarked)detail=[detail stringByAppendingString:@" Bookmarks return when you restore it."];
    sqlite3_int64 revision=local.revision;
    void (^remove)(UIAlertAction *)=^(UIAlertAction *a){
        if(!self.view.window || self->rootKey!=zoom || self->local.revision!=revision || self->local.unsaved || self->field.markedTextRange || ![self->field.text isEqual:self->storedText])return;
        __block NSRange focus;
        uint32_t survivor=[self commitAppend:^uint32_t(uint64_t h){
            uint32_t pos[4]={r.location,NSMaxRange(r),0,0};
            uint32_t target=blood_ios_delete(h,key,zoom,true,pos,4);
            focus=NSMakeRange(pos[2],pos[3]-pos[2]);return target;
        }];
        if(!survivor){[self showReceipt:@"Couldn’t save. Nothing moved to Trash." key:nil];return;}
        [self forgetRemovedRows];[self readBookmarks];
        [self loadRow:survivor selection:focus];
        NSString *deleted=count==1?[NSString stringWithFormat:@"%@ in Trash",name.length?QuickAddPreview(name,18):@"Bullet"]:[NSString stringWithFormat:@"%lu bullets in Trash",(unsigned long)count];
        [self showReceipt:mirror?[@"Mirror removed from " stringByAppendingString:parent]:deleted key:nil action:Deleted];
        [self showActiveRow];
    };
    if(!confirm && count==1&&!bookmarked){remove(nil);return;}
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:mirror?@"Remove this mirror":@"Move to Trash" style:UIAlertActionStyleDestructive handler:remove]];
    [self presentViewController:ask animated:YES completion:nil];
}
- (void)insertAt:(uint32_t)key place:(uint32_t)place {
    if(!snapshotMode||labCopy||field.markedTextRange||local.locked)return;
    [self storeRow];
    if(local.unsaved){[self transferError:@"Save your changes before adding a bullet."];return;}
    NSData *uuid=[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSUTF8StringEncoding];
    uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
    uint32_t added=[self commitAppend:^uint32_t(uint64_t h){return blood_ios_insert(h,key,place,uuid.bytes,uuid.length,stamp);}];
    if(!added){[self transferError:@"No bullet added. Check available storage and the outline size."];return;}
    [self clearReceipt];[self loadRow:added selection:NSMakeRange(0,0)];[self showActiveRow];[self revealCaret];
}
- (BOOL)canQueueStructure {
    if(!labCopy)return YES;
#if TARGET_OS_SIMULATOR
    return !anchorKey && LabCanQueue(local);
#else
    return NO;
#endif
}
- (BOOL)canComplete:(uint32_t)key {
    if(!labCopy)return !local.locked;
    if(![self canQueueStructure] || (blood_ios_row_policy(bookHandle,key)&2))return NO;
    uint32_t kind=blood_ios_kind(bookHandle,key);
    return kind==1 || kind==2;
}
- (BOOL)pendingMove {
#if TARGET_OS_SIMULATOR
    NSString *kind=local.lab[@"move"][@"kind"];
    return sharedMenu && !local.lab[@"undone"] && !local.lab[@"move"][@"beforeId"] && ([kind isEqual:@"move"] || [kind isEqual:@"outdent"]);
#else
    return NO;
#endif
}
- (BOOL)canPickMove:(uint32_t)key {
    if(outlineQuery)return NO;
    // Cross-parent append and Outdent still need a text-only prefix.
#if TARGET_OS_SIMULATOR
    if(labCopy)for(NSDictionary *step in local.lab[@"steps"])if(![step[@"kind"] isEqual:@"text"])return NO;
#endif
    if(labCopy)return [self canQueueStructure] && blood_ios_linked_appendable(bookHandle,key);
    return !snapshotMode || blood_ios_can_detach(bookHandle,key);
}
- (uint32_t)neighborFor:(uint32_t)key down:(BOOL)down {
    if(!snapshotMode || key==rootKey || local.locked || local.unsaved || field.markedTextRange ||
       outlineQuery || anchorKey || ![visibleKeys containsObject:@(key)])return 0;
    if(![self canQueueStructure])return 0;
    uint32_t other=blood_ios_swap_neighbor(bookHandle,key,down);
    return other && [visibleKeys containsObject:@(other)]?other:0;
}
- (void)swapBullet:(uint32_t)key with:(uint32_t)other down:(BOOL)down {
    if(field.markedTextRange || switching)return;
    BOOL resume=field.isFirstResponder && activeRow==key && !activeMirror;
    [self storeRow];
    if(!other || [self neighborFor:key down:down]!=other)return;
    NSRange selection=activeRow==key&&!activeMirror?field.selectedRange:NSMakeRange(0,0);
#if TARGET_OS_SIMULATOR
    uint32_t source=down?other:key,anchor=down?key:other;
    NSDictionary *intent=nil;
    if(labCopy){
        uint32_t row[4];if(!blood_ios_scope(bookHandle,key,row,4))return;
        NSString *identifier=PhysicalID(bookHandle,source),*follower=PhysicalID(bookHandle,anchor);
        NSString *parent=row[3]?PhysicalID(bookHandle,row[3]):nil;
        if(!identifier || !follower || (row[3] && !parent))return;
        // Down is transmitted as a move of the next sibling. Keep the
        // selected bullet in the local journal, outside the retry payload.
        intent=@{@"kind":@"move",@"id":identifier,@"to":parent?:NSNull.null,@"beforeId":follower,@"selectedID":down?follower:identifier};
    }
#endif
    if(blood_ios_swap(bookHandle,key,down,other,selection.location,NSMaxRange(selection))!=other)return;
#if TARGET_OS_SIMULATOR
    if(intent){LabRecord(local,bookHandle,0,intent);[self markPendingSync];}
#endif
    [self saveOutline];[self clearReceipt];[self loadRow:key selection:selection];[self showActiveRow];
    if(resume && field.editable)[field becomeFirstResponder];
    if(!local.unsaved)[self showReceipt:down?@"Moved down":@"Moved up" key:nil action:Reordered];
    [self highlightRow];
}
- (NSDictionary *)labNest:(uint32_t)key operation:(uint32_t)op {
#if TARGET_OS_SIMULATOR
    if(!labCopy || !key || key==rootKey || outlineQuery || ![self canQueueStructure])return nil;
    NSDictionary *last=nil;
    for(NSDictionary *step in [local.lab[@"steps"] reverseObjectEnumerator]){
        if(![step[@"kind"] isEqual:@"text"]){last=step;break;}
    }
    BOOL fresh=op==4 && [last[@"kind"] isEqual:@"split"];
    if(last && !fresh)return nil;
    uint32_t plan[4]={0};
    if(!blood_ios_linked_nest(bookHandle,key,rootKey,op,plan,4))return nil;
    uint32_t target=plan[2];
    if(op==4 && ![visibleKeys containsObject:@(target)])return nil;
    NSString *source=PhysicalID(bookHandle,key);
    if(!source)return nil;
    NSString *to=target?PhysicalID(bookHandle,target):nil;
    if(target && !to)return nil;
    if(fresh){
        uint32_t span[4];
        if(![source isEqual:last[@"id"]] || ![to isEqual:last[@"sourceId"]] ||
           !blood_ios_scope(bookHandle,target,span,4) || span[1]!=span[0]+1)return nil;
        return @{@"kind":@"move",@"id":source,@"to":to,@"beforeId":NSNull.null};
    }
    if(plan[3]){
        NSString *after=PhysicalID(bookHandle,plan[3]);
        if(!after)return nil;
        return @{@"kind":@"outdent",@"id":source,@"to":to?:NSNull.null,@"after":after};
    }
    return @{@"kind":@"move",@"id":source,@"to":to?:NSNull.null};
#else
    return nil;
#endif
}
- (void)pickDestinationForMirror:(uint32_t)mirror {
    NSData *keys=selectedBranches;
    if(field.markedTextRange || local.locked || outlineQuery || (!keys && !mirror && ![self canPickMove:activeRow]))return;
    if(labCopy && mirror){
        if(![self canQueueStructure] || (blood_ios_row_policy(bookHandle,mirror)&2))return;
        mirror=blood_ios_mirror_source(bookHandle,mirror)?:mirror;
    }
    if(keys && (![self canSelectBranches] || self.presentedViewController))return;
    if(!keys){[field resignFirstResponder]; [self storeRow];}
    if(local.unsaved){[self transferError:@"Save your changes before choosing a destination."];return;}
    sqlite3_int64 revision=local.revision;
    uint32_t first=mirror?:anchorKey?:activeRow,last=keys?edgeKey:mirror?:edgeKey?:activeRow;
    CGPoint offset=paper.contentOffset;
    NSUInteger slot=[visibleKeys indexOfObject:@(first)];
    uint32_t branch[4];
    NSString *from=nil;
    if(snapshotMode && !mirror && first==last && blood_ios_mirror_source(bookHandle,first) && blood_ios_scope(bookHandle,first,branch,4))
        from=scribble?@"Hidden note":QuickAddPreview([self titleForKey:branch[3]],24);
    __weak Editor *owner=self;
    NSString *recents=[local.name stringByAppendingString:mirror?@".mirrorRecent":@".recent"];
    UIViewController *sheet=MovePicker(bookHandle,first,last,keys,recents,stars,scribble,mirror!=0,labCopy,^uint32_t(uint32_t target,NSString *title){
        Editor *e=owner; if(!e)return 0;
        if(keys){
            if(title || e->selectedBranches!=keys || e->local.revision!=revision || ![e canSelectBranches])return 0;
            uint32_t count=(uint32_t)keys.length/4;
            NSMutableData *ids=[NSMutableData data];
            if(mirror)for(uint32_t i=0;i<count;i++)[ids appendData:[e newOutlineIDs:NO]];
            uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
            uint32_t result=[e commitAppend:^uint32_t(uint64_t h){
                return blood_ios_place_group(h,keys.bytes,count,target,mirror!=0,ids.bytes,ids.length,stamp);
            }];
            if(!result)return 0;
            NSString *name=QuickAddPreview([e titleForKey:target],24);
            [e finishPlacement:result mirror:mirror!=0 destination:name slot:slot offset:offset];
            return target?:result;
        }
        if(mirror){
            if(e->local.unsaved || e->field.markedTextRange || title || e->local.revision!=revision)return 0;
            NSString *identity=NSUUID.UUID.UUIDString.lowercaseString;
            NSData *uuid=[identity dataUsingEncoding:NSUTF8StringEncoding];
            uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
            uint32_t (^append)(uint64_t)=^uint32_t(uint64_t h){return blood_ios_mirror(h,mirror,target,uuid.bytes,uuid.length,stamp);};
            uint32_t added=0;
#if TARGET_OS_SIMULATOR
            if(e->labCopy){
                NSString *source=PhysicalID(e->bookHandle,mirror),*parent=target?PhysicalID(e->bookHandle,target):nil;
                if(!source || (target && !parent) || ((blood_ios_row_policy(e->bookHandle,mirror)|blood_ios_row_policy(e->bookHandle,target))&6))return 0;
                NSDictionary *command=@{@"kind":@"mirror",@"id":identity,@"sourceId":source,@"parentId":parent?:NSNull.null,@"createdAt":@(stamp)};
                added=[e commitLabCreation:command append:append];
            }else
#endif
            added=[e commitAppend:append];
            if(!added)return 0;
            [e loadRow:e->activeRow selection:e->field.selectedRange];
            e->paper.contentOffset=offset;
            NSString *name=e->scribble?@"destination":QuickAddPreview([e titleForKey:target],30);
            [e showReceipt:[NSString stringWithFormat:@"Mirrored to %@",name] key:@(added) action:Mirrored];
            return target?:added;
        }
        uint32_t key=first,dest=target;
#if TARGET_OS_SIMULATOR
        NSDictionary *intent=nil;
        if(e->labCopy){
            uint32_t sourceScope[4];
            if(title || ![e canPickMove:first] || !blood_ios_scope(e->bookHandle,first,sourceScope,4) || sourceScope[3]==target || (blood_ios_row_policy(e->bookHandle,target)&6))return 0;
            NSString *source=PhysicalID(e->bookHandle,first),*parent=target?PhysicalID(e->bookHandle,target):nil;
            if(!source || (target && !parent))return 0;
            intent=@{@"kind":@"move",@"id":source,@"to":parent?:NSNull.null,@"destination":@(target)};
        }
#endif
        if(title){
            NSData *data=[title dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            dest=blood_ios_create_move(e->bookHandle,first,last,data.bytes,data.length/2);
            if(!dest)return 0;
        }else key=blood_ios_move(e->bookHandle,first,last,target,3);
        if(!key)return 0;
#if TARGET_OS_SIMULATOR
        if(intent){LabRecord(e->local,e->bookHandle,0,intent);[e markPendingSync];}
#endif
        [e saveOutline];
        if(e->anchorKey)[e endSelection];
        if(e->snapshotMode){
            [e indexRows];
            uint32_t nearby=[e->visibleKeys[MIN(slot,e->visibleKeys.count-1)] unsignedIntValue];
            if([e->visibleKeys containsObject:@(key)])nearby=key;
            [e loadRow:nearby selection:NSMakeRange(0,0)];
            e->paper.contentOffset=CGPointMake(0,MIN(offset.y,MAX(0,e->paper.contentSize.height-e->paper.bounds.size.height)));
            NSString *name=e->scribble?@"destination":QuickAddPreview([e titleForKey:target],36);
            NSString *message=from?[NSString stringWithFormat:@"Mirror moved from %@ to %@",from,name]:[NSString stringWithFormat:@"Moved to %@",name];
            if(!e->local.unsaved)[e showReceipt:message key:@(key) action:Moved];
            if(nearby==key && CGRectIntersectsRect(e->paper.bounds,e->field.frame))[e highlightRow];
        }else{
            [e loadRow:key selection:NSMakeRange(0,0)];[e showActiveRow];
        }
        return dest?:key;
    });
    UIViewController *list=((UINavigationController *)sheet).topViewController;
    if(keys.length>4){
        list.title=[NSString stringWithFormat:mirror?@"Mirror %lu bullets to":@"Move %lu bullets to",(unsigned long)keys.length/4];
    }else if(from){
        list.title=@"Move this mirror";
        list.navigationItem.prompt=[NSString stringWithFormat:@"%@ · From %@",scribble?@"Hidden note":QuickAddPreview([self titleForKey:first],22),from];
    }else if(first==last)list.title=[NSString stringWithFormat:@"%@ “%@” %@",mirror?@"Mirror":@"Move",scribble?@"Hidden note":QuickAddPreview([self titleForKey:first],mirror?14:18),snapshotMode?@"to":@"inside"];
    [self presentViewController:sheet animated:YES completion:nil];
}
- (void)dealloc { [ticker invalidate];[watchTimer invalidate];if (bookHandle) blood_ios_drop_book(bookHandle); }
- (void)installNotebook {
    __weak Editor *owner = self;
    scribble = [NSUserDefaults.standardUserDefaults boolForKey:@"Scribble"];
    scriptTitle = [[UILabel alloc] initWithFrame:CGRectMake(19,self.view.safeAreaInsets.top+47,180,42)];
    scriptTitle.backgroundColor = PageColor();
    scriptTitle.text = @" Friday night";
    scriptTitle.font = ScriptFont(24);
    scriptTitle.hidden = !scribble || bookHandle;
    scriptTitle.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:scriptTitle];
    if(bookHandle){
        UIView *header=[UIView new]; header.backgroundColor=PageColor();
        header.translatesAutoresizingMaskIntoConstraints=NO;
        [self.view insertSubview:header belowSubview:paper.superview];
        [NSLayoutConstraint activateConstraints:@[[header.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],[header.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],[header.topAnchor constraintEqualToAnchor:self.view.topAnchor],[header.bottomAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.topAnchor constant:110]]];
    }
    UIStackView *tools = [UIStackView new];
    tools.spacing = 8;
    tools.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:tools];
    UILayoutGuide *safe = readingColumn;
    [NSLayoutConstraint activateConstraints:@[[tools.topAnchor constraintEqualToAnchor:safe.topAnchor constant:3],[tools.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-20],[scriptTitle.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:19],[scriptTitle.topAnchor constraintEqualToAnchor:safe.topAnchor constant:48],[scriptTitle.widthAnchor constraintEqualToConstant:170],[scriptTitle.heightAnchor constraintEqualToConstant:40]]];
    player = SheetAction(@"Media options",@"play.rectangle",NO,^{ [owner offerPlayer]; });
    player.hidden = YES;
    [tools addArrangedSubview:player];
    UIButton *pen = SheetAction(@"Scribble",@"pencil.and.scribble",NO,^{
        Editor *e = owner;
        if (!e || e->field.markedTextRange) return;
        e->scribble = !e->scribble;
        e->scriptTitle.hidden = !e->scribble || e->bookHandle;
        [NSUserDefaults.standardUserDefaults setBool:e->scribble forKey:@"Scribble"];
        [e rebuildRows];
        [e refresh];
    });
    [tools addArrangedSubview:pen];
    if (!bookHandle) return;
    timerButton = SheetAction(@"Focus",nil,NO,^{ [owner focusOptions]; });
    timerButton.titleLabel.font = [UIFont monospacedDigitSystemFontOfSize:15 weight:UIFontWeightMedium];
    [player removeFromSuperview]; [pen removeFromSuperview];
    tools.spacing=5;
    trail=[NSMutableArray array];
    stars=local?[[NSUserDefaults.standardUserDefaults arrayForKey:[local.name stringByAppendingString:@".stars"]] mutableCopy]:nil;
    recent=local?[[NSUserDefaults.standardUserDefaults arrayForKey:[local.name stringByAppendingString:@".visits"]] mutableCopy]:nil;
    if(!stars)stars=[NSMutableArray array]; if(!recent)recent=[NSMutableArray array];
    // Resolve old positional keys while this copy still has its original order.
    if(snapshotMode && !local.locked){
        for(NSMutableArray *list in @[stars,recent]){
            for(NSUInteger i=0;i<list.count;i++)list[i]=@(blood_ios_upgrade_key(bookHandle,[list[i] unsignedIntValue]));
            [list removeObject:@0];
            [NSUserDefaults.standardUserDefaults setObject:list forKey:[local.name stringByAppendingString:list==stars?@".stars":@".visits"]];
        }
        if(!labCopy){
            // Retain old device shortcuts in Recent without writing them to an imported file.
            for(NSNumber *key in stars)if(![recent containsObject:key])[recent addObject:key];
            [NSUserDefaults.standardUserDefaults setObject:recent forKey:[local.name stringByAppendingString:@".visits"]];
            [self readBookmarks];
        }
    }
    backButton=SheetAction(@"Back",nil,NO,^{[owner goBack];});
    [backButton.widthAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    [backButton setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
    [backButton setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
    [tools addArrangedSubview:backButton];
    [tools setCustomSpacing:12 afterView:backButton];
    pathButton=[UIButton buttonWithType:UIButtonTypeSystem];
    pathButton.preferredBehavioralStyle=UIBehavioralStylePad;
    pathButton.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
    pathButton.titleLabel.lineBreakMode=NSLineBreakByTruncatingTail;
    pathButton.titleLabel.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    pathButton.tintColor=UIColor.labelColor;
    [pathButton setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [pathButton setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    pathButton.showsMenuAsPrimaryAction=YES;
    pathButton.menu=[UIMenu menuWithChildren:@[[UIDeferredMenuElement elementWithUncachedProvider:^(void (^done)(NSArray<UIMenuElement *> *)){done([owner places]?:@[]);}]]];
    [tools addArrangedSubview:pathButton];
    queryButton=[UIButton buttonWithConfiguration:UIButtonConfiguration.plainButtonConfiguration primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner openFind];}]];
    queryButton.showsLargeContentViewer=YES;
    [queryButton addInteraction:[UILargeContentViewerInteraction new]];
    queryButton.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
    [queryButton setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [queryButton setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    UIButton *clear=SheetAction(@"Clear search",@"xmark.circle.fill",NO,^{[owner goBack];});
    UIButtonConfiguration *close=UIButtonConfiguration.plainButtonConfiguration;
    close.image=[UIImage systemImageNamed:@"xmark.circle.fill"];close.baseForegroundColor=AccentInk();clear.configuration=close;
    if(snapshotMode && !labCopy && local && !local.locked)savedFilters=ReadFilters();
    pinFilter=SheetAction(@"Save filter",@"pin",NO,^{[owner toggleSavedFilter];});
    showHidden=SheetAction(@"Show hidden",nil,NO,^{[owner toggleCompletedVisibility];});
    [showHidden setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
    queryRow=[[UIStackView alloc] initWithArrangedSubviews:@[queryButton,showHidden,pinFilter,clear]];
    queryRow.alignment=UIStackViewAlignmentCenter;
    queryBar=[[UIStackView alloc] initWithArrangedSubviews:@[queryRow]];
    queryBar.axis=UILayoutConstraintAxisVertical;
    queryBar.layer.cornerRadius=22;queryBar.layer.cornerCurve=kCACornerCurveContinuous;
    queryBar.backgroundColor=[UIColor.systemBlueColor colorWithAlphaComponent:.1];
    queryBar.translatesAutoresizingMaskIntoConstraints=NO;[self.view addSubview:queryBar];
    queryTop=[queryBar.topAnchor constraintEqualToAnchor:safe.topAnchor constant:55];
    queryHeight=[queryButton.heightAnchor constraintEqualToConstant:44];
    [NSLayoutConstraint activateConstraints:@[queryTop,queryHeight,[queryBar.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16],[queryBar.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16]]];
    NSLayoutConstraint *leading=[tools.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16];
    leading.priority=UILayoutPriorityRequired-1;
    leading.active=YES;
    if (@available(iOS 26.0, macCatalyst 26.0, *)) {
        UILayoutGuide *clear=[self.view layoutGuideForLayoutRegion:[UIViewLayoutRegion safeAreaLayoutRegionWithCornerAdaptation:UIViewLayoutRegionAdaptivityAxisHorizontal]];
        [tools.leadingAnchor constraintGreaterThanOrEqualToAnchor:clear.leadingAnchor constant:8].active=YES;
    }
    timerButton.hidden=YES;
    timerButton.translatesAutoresizingMaskIntoConstraints=NO;
    [self.view addSubview:timerButton];
    [NSLayoutConstraint activateConstraints:@[[timerButton.topAnchor constraintEqualToAnchor:safe.topAnchor constant:56],[timerButton.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16],[timerButton.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16]]];
    spotlightButton=SheetAction(@"Turn off Spotlight mode",@"viewfinder",YES,^{[owner setSpotlight:NO];});
    // Prominent glass retints the symbol white over the light disk in Dark Mode.
    UIButtonConfiguration *lit=UIButtonConfiguration.filledButtonConfiguration;
    lit.image=spotlightButton.configuration.image;
    lit.preferredSymbolConfigurationForImage=spotlightButton.configuration.preferredSymbolConfigurationForImage;
    lit.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    lit.baseBackgroundColor=UIColor.labelColor;lit.baseForegroundColor=UIColor.systemBackgroundColor;
    spotlightButton.configuration=lit;
    [tools addArrangedSubview:spotlightButton];
    calendarButton=SheetAction(@"Today",@"calendar",NO,^{[owner calendarShortcut];});
    for(NSString *event in @[NSCalendarDayChangedNotification,UIApplicationDidBecomeActiveNotification,NSSystemTimeZoneDidChangeNotification])
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(calendarChanged:) name:event object:nil];
    UIStackView *actions=[UIStackView new];
    [actions addArrangedSubview:calendarButton];
    [self registerForTraitChanges:@[UITraitPreferredContentSizeCategory.class,UITraitAccessibilityContrast.class] withHandler:^(__kindof Editor *editor,UITraitCollection *previousTraits){
        [editor readingSizeChanged];
    }];
    [actions addArrangedSubview:findButton=SheetAction(@"Find",@"magnifyingglass",NO,^{[owner openFind];})];
    if((!labCopy || ([NSUserDefaults.standardUserDefaults boolForKey:@"SyncLab"] && [NSUserDefaults.standardUserDefaults stringForKey:[local.name stringByAppendingString:@".labBase"]])) && !local.locked)
        [actions addArrangedSubview:labCapture=SheetAction(@"Quick add",@"square.and.pencil",NO,^{[owner capture];})];
    UIButton *list = moreButton=SheetAction(@"More",@"ellipsis",NO,^{});
    list.showsMenuAsPrimaryAction = YES;
    list.menu = [UIMenu menuWithChildren:@[[UIDeferredMenuElement elementWithUncachedProvider:^(void (^finish)(NSArray<UIMenuElement *> *)){
        finish([owner outlineActions:0] ?: @[]);
    }]]];
    [actions addArrangedSubview:list];
    for(UIButton *button in actions.arrangedSubviews){
        button.preferredBehavioralStyle=UIBehavioralStylePad;
        UIButtonConfiguration *plain=UIButtonConfiguration.plainButtonConfiguration;
        plain.image=button.configuration.image;
        plain.contentInsets=NSDirectionalEdgeInsetsZero;
        plain.preferredSymbolConfigurationForImage=[UIImageSymbolConfiguration configurationWithPointSize:TARGET_OS_MACCATALYST?12:18 weight:UIImageSymbolWeightRegular];
        plain.baseForegroundColor=UIColor.labelColor;
        button.configuration=plain;
    }
    UIVisualEffect *material=[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemChromeMaterial];
    if(@available(iOS 26,*))material=[UIGlassEffect effectWithStyle:UIGlassEffectStyleRegular];
    UIVisualEffectView *group=[[UIVisualEffectView alloc] initWithEffect:material];
    if(@available(iOS 26,*))group.cornerConfiguration=[UICornerConfiguration capsuleConfiguration];
    else {group.layer.cornerRadius=22;group.clipsToBounds=YES;}
    if(TARGET_OS_MACCATALYST){
        group.effect=nil;group.backgroundColor=Palette(0xf8f8f8,0x2c2c2c);group.clipsToBounds=NO;
        group.layer.cornerRadius=22;group.layer.shadowOpacity=.10;
        group.layer.shadowRadius=10;group.layer.shadowOffset=CGSizeMake(0,3);
    }
    [tools addArrangedSubview:group];
    actions.translatesAutoresizingMaskIntoConstraints=NO;
    [group.contentView addSubview:actions];
    [NSLayoutConstraint activateConstraints:@[[actions.topAnchor constraintEqualToAnchor:group.contentView.topAnchor],
        [actions.bottomAnchor constraintEqualToAnchor:group.contentView.bottomAnchor],
        [actions.leadingAnchor constraintEqualToAnchor:group.contentView.leadingAnchor constant:4],
        [actions.trailingAnchor constraintEqualToAnchor:group.contentView.trailingAnchor constant:-4]]];
    pageTools=tools;
    backGesture=[[UIPanGestureRecognizer alloc] initWithTarget:self action:@selector(swipeBack:)];
    backGesture.delegate=self; backGesture.maximumNumberOfTouches=1;
    [self.view addGestureRecognizer:backGesture];
    [paper.panGestureRecognizer requireGestureRecognizerToFail:backGesture];
    [self updatePath];
    selectionTools=[UIStackView new]; selectionTools.spacing=5; selectionTools.hidden=YES;
    selectionTools.backgroundColor=PageColor(); selectionTools.translatesAutoresizingMaskIntoConstraints=NO;
    [self.view addSubview:selectionTools];
    [NSLayoutConstraint activateConstraints:@[[selectionTools.topAnchor constraintEqualToAnchor:tools.topAnchor],[selectionTools.leadingAnchor constraintEqualToAnchor:tools.leadingAnchor constant:-4],[selectionTools.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-12]]];
    selectionCount=[UILabel new]; selectionCount.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline]; selectionCount.adjustsFontSizeToFitWidth=YES;
    [selectionTools addArrangedSubview:selectionCount];
    if(snapshotMode){
        selectionCount.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
        selectionCount.adjustsFontForContentSizeCategory=YES;
        [selectionCount setContentHuggingPriority:UILayoutPriorityDefaultLow-1 forAxis:UILayoutConstraintAxisHorizontal];
        [selectionCount setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
        selectionUndo=SheetAction(@"Undo selection move",@"arrow.uturn.backward",NO,^{[owner undoSelectionMove];});
        selectionRedo=SheetAction(@"Redo selection move",@"arrow.uturn.forward",NO,^{[owner redoSelectionMove];});
        [selectionTools addArrangedSubview:selectionUndo];[selectionTools addArrangedSubview:selectionRedo];
        selectionComplete=SheetAction(@"Complete",nil,NO,^{Editor *e=owner;if(e)[e applySelection:(uint32_t)e->selectionComplete.tag style:nil];});
        selectionComplete.accessibilityHint=@"Changes the selected bullets and their mirrors, not their children";
        UIButton *moreSelection=SheetAction(@"More selection actions",@"ellipsis",NO,^{});
        moreSelection.showsMenuAsPrimaryAction=YES;
        moreSelection.preferredMenuElementOrder=UIContextMenuConfigurationElementOrderFixed;
        moreSelection.menu=[UIMenu menuWithChildren:@[[UIDeferredMenuElement elementWithUncachedProvider:^(void (^finish)(NSArray<UIMenuElement *> *)){
            finish([owner selectionActions]?:@[]);
        }]]];
        copySelection=SheetAction(@"Copy",nil,NO,^{[owner copySelectedMarkdown];});
        copySelection.accessibilityLabel=copySelection.largeContentTitle=@"Copy as Markdown";
        copySelection.accessibilityHint=@"Includes hidden children and spoilers";
        selectionMove=SheetAction(@"Move",nil,NO,^{[owner pickDestinationForMirror:0];});
        selectionButtons=[[UIStackView alloc] initWithArrangedSubviews:@[selectionComplete,selectionMove,copySelection,moreSelection]];
        selectionButtons.spacing=8;
        for(UIButton *button in selectionButtons.arrangedSubviews){
            button.configurationUpdateHandler=^(UIButton *b){
                UIButtonConfiguration *c=b.configuration;
                c.contentInsets=NSDirectionalEdgeInsetsMake(0,8,0,8);
                UIColor *ink=b.enabled?UIColor.labelColor:UIColor.secondaryLabelColor;
                c.imageColorTransformer=^UIColor *(UIColor *original){return ink;};
                c.titleTextAttributesTransformer=^NSDictionary *(NSDictionary *attrs){
                    NSMutableDictionary *title=[attrs mutableCopy];title[NSForegroundColorAttributeName]=ink;return title;
                };
                b.configuration=c;
            };
        }
        [copySelection.widthAnchor constraintGreaterThanOrEqualToConstant:84].active=YES;
        selectionReason=[UILabel new];selectionReason.textColor=DetailInk();selectionReason.textAlignment=NSTextAlignmentCenter;
        selectionReason.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraExtraLarge;
        selectionReason.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];selectionReason.adjustsFontForContentSizeCategory=YES;selectionReason.numberOfLines=0;
        UIButton *edges=SheetAction(@"Move to top or bottom",@"ellipsis",NO,^{});
        edges.showsMenuAsPrimaryAction=YES;
        edges.preferredMenuElementOrder=UIContextMenuConfigurationElementOrderFixed;
        edges.menu=[UIMenu menuWithChildren:@[[UIDeferredMenuElement elementWithUncachedProvider:^(void (^finish)(NSArray<UIMenuElement *> *)){
            finish([owner selectionEdges]?:@[]);
        }]]];
        arrangeButtons=[[UIStackView alloc] initWithArrangedSubviews:@[
            SheetAction(@"Move up",@"arrow.up",NO,^{[owner moveSelection:1 kind:MoveOneStep];}),
            SheetAction(@"Move down",@"arrow.down",NO,^{[owner moveSelection:2 kind:MoveOneStep];}),
            SheetAction(@"Outdent",@"decrease.indent",NO,^{[owner moveSelection:2 kind:ChangeLevel];}),
            SheetAction(@"Indent",@"increase.indent",NO,^{[owner moveSelection:1 kind:ChangeLevel];}),
            edges,SheetAction(@"Back",nil,NO,^{[owner setArranging:NO];})]];
        arrangeButtons.spacing=4;arrangeButtons.hidden=YES;
        selectionDock=[[UIStackView alloc] initWithArrangedSubviews:@[selectionReason,selectionButtons,arrangeButtons]];
        selectionDock.axis=UILayoutConstraintAxisVertical;selectionDock.alignment=UIStackViewAlignmentCenter;
        selectionDock.translatesAutoresizingMaskIntoConstraints=NO;selectionDock.spacing=6;selectionDock.hidden=YES;
        [self.view addSubview:selectionDock];
        selectionBottom=[paper.bottomAnchor constraintLessThanOrEqualToAnchor:selectionDock.topAnchor constant:-8];
        [NSLayoutConstraint activateConstraints:@[[selectionDock.centerXAnchor constraintEqualToAnchor:safe.centerXAnchor],[selectionDock.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor constant:-8],[selectionDock.widthAnchor constraintLessThanOrEqualToAnchor:safe.widthAnchor constant:-24]]];
        UIButton *done=SheetAction(@"Done",nil,NO,^{[owner endSelection];});
        [done setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [selectionTools addArrangedSubview:done];
        selectionHint=[UILabel new];selectionHint.hidden=YES;selectionHint.textColor=DetailInk();
        selectionHint.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];selectionHint.adjustsFontForContentSizeCategory=YES;
        selectionHint.numberOfLines=2;selectionHint.textAlignment=NSTextAlignmentCenter;
        // Keep the selected bullet in place as the keyboard dismisses.
        [selectionDock insertArrangedSubview:selectionHint atIndex:0];
        return;
    }
    [selectionTools addArrangedSubview:SheetAction(@"Move bullets",@"folder",NO,^{[owner pickDestinationForMirror:0];})];
    NSArray *selectionActions=@[@"Copy bullets",@"Cut bullets",@"Paste over bullets",@"Delete bullets",@"Cancel selection"];
    NSArray *icons=@[@"doc.on.doc",@"scissors",@"doc.on.clipboard",@"trash",@"xmark"];
    for (int i=0;i<5;i++) [selectionTools addArrangedSubview:SheetAction(selectionActions[i],icons[i],NO,^{[owner selectionAction:i];})];
}
#import "Navigation.h"
#import "Transfer.h"
#if TARGET_OS_SIMULATOR
- (void)showLocalReview {
    // Keep the current Blood handle (including Undo and the reading position).
    // This copy no longer owns a sync ticket, even after a relaunch.
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    NSString *latest=[prefs stringForKey:[originalFile stringByAppendingString:@".latestLab"]];
    if(!IsOutlineCopy(originalFile,latest))return;
    NSArray *items=copyMenu.menu.children;
    if(sharedMenu){
        items=[sharedMenu.children subarrayWithRange:NSMakeRange(1,sharedMenu.children.count-1)];
        sharedMenu=nil;labCapture.hidden=YES;[watchTimer invalidate];[watch.task cancel];
        [copyMenu removeTarget:self action:@selector(openLab) forControlEvents:UIControlEventTouchUpInside];
    }
    __weak Editor *owner=self;
    BOOL pending=[[prefs arrayForKey:[originalFile stringByAppendingString:@".labReviews"]] containsObject:local.name];
    UIAction *action=[UIAction actionWithTitle:pending?@"Compare with shared copy":@"Back to shared copy" image:[UIImage systemImageNamed:@"doc.on.doc"] identifier:@"reviewLocal" handler:^(UIAction *a){
        if(pending)[owner compareSavedCopy:latest];else [owner visitSavedCopy:latest];
    }];
    copyMenu.menu=[UIMenu menuWithChildren:[@[action] arrayByAddingObjectsFromArray:items]];
    if(!pending)return;
    UIButtonConfiguration *config=copyMenu.configuration;
    config.title=@"Local copy · Won’t sync · Review";config.image=nil;config.baseForegroundColor=WarningInk();
    copyMenu.configuration=config;copyMenu.showsMenuAsPrimaryAction=NO;
    [copyMenu addAction:action forControlEvents:UIControlEventTouchUpInside];
    copyMenu.accessibilityHint=@"Compare with the shared copy. Your changes stay on this device.";
}
- (void)showReviews:(NSArray *)reviews {
    __weak Editor *owner=self;
    NSMutableArray *items=[NSMutableArray array];
    NSString *single=nil;
    for(NSString *file in reviews)if(IsOutlineCopy(originalFile,file)){
        single=file;
        [items addObject:[UIAction actionWithTitle:CopyTitle(file) image:[UIImage systemImageNamed:@"doc.text"] identifier:nil handler:^(UIAction *a){[owner compareSavedCopy:file];}]];
    }
    UIButtonConfiguration *config=copyMenu.configuration;
    BOOL unsent=single && [NSUserDefaults.standardUserDefaults boolForKey:[single stringByAppendingString:@".unsent"]];
    config.title=items.count>1?[NSString stringWithFormat:@"Review %lu local copies",(unsigned long)items.count]:items.count?(unsent?@"Shared copy · Review local edits":@"Compare copies"):@"Shared test outline";
    if(!items.count && [watch.state isEqual:@"offline"])config.title=@"Can’t check for changes · Retrying";
    config.image=items.count==1?nil:[UIImage systemImageNamed:@"chevron.down" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:11 weight:UIImageSymbolWeightSemibold]];
    config.baseForegroundColor=items.count?WarningInk():DetailInk();
    copyMenu.configuration=config;
    copyMenu.menu=[UIMenu menuWithChildren:[items arrayByAddingObjectsFromArray:sharedMenu.children]];
    [copyMenu removeActionForIdentifier:@"reviewLocal" forControlEvents:UIControlEventTouchUpInside];
    copyMenu.showsMenuAsPrimaryAction=items.count!=1;
    copyMenu.accessibilityHint=nil;
    copyMenu.accessibilityCustomActions=nil;
    if(items.count==1){
        [copyMenu addAction:[UIAction actionWithTitle:@"Compare text" image:nil identifier:@"reviewLocal" handler:^(UIAction *a){[owner compareSavedCopy:single];}] forControlEvents:UIControlEventTouchUpInside];
        copyMenu.accessibilityHint=@"Compare this copy with the earlier one.";
    }
}
- (void)compareSavedCopy:(NSString *)file {
    if(field.markedTextRange||local.locked||self.presentedViewController||!IsOutlineCopy(originalFile,file))return;
    if(scribble){[self showReceipt:@"Turn off Scribble to compare text" key:nil];return;}
    [field resignFirstResponder];[self storeRow];
    if(local.unsaved){[self transferError:@"Save your changes before comparing copies."];return;}
    LocalBook *prior=[LocalBook new];
    uint64_t priorBook=[prior open:file seed:0];
    NSArray *old=priorBook&&!prior.locked?LabComparisonRows(priorBook):nil;
    BOOL viewingLocal=!sharedMenu;
    LocalBook *draft=viewingLocal?local:prior;
    BOOL unsent=[NSUserDefaults.standardUserDefaults boolForKey:[draft.name stringByAppendingString:@".unsent"]];
    NSArray *sent=unsent?draft.lab[@"frozen"][@"nodes"]:nil;
    NSArray *here=LabComparisonRows(bookHandle);
    NSArray *changes=LabDifferences(viewingLocal?here:old,viewingLocal?old:here,sent,sent?LabComparisonCommands(draft.lab):draft.lab[@"steps"]?:draft.lab[@"frozen"][@"commands"]);
    LocalBook *linked=viewingLocal?prior:local;
    NSString *target=linked.name;
    NSUserDefaults *defaults=NSUserDefaults.standardUserDefaults;
    NSString *latest=[originalFile stringByAppendingString:@".latestLab"];
    NSString *draftKey=[target stringByAppendingString:@".draft"];
    if(sent && !anchorKey && [target isEqual:[defaults stringForKey:latest]]){
        for(NSMutableDictionary *change in changes)if(change[@"parentID"]){
            NSData *identity=[change[@"originalID"] dataUsingEncoding:NSUTF8StringEncoding];
            uint64_t handle=viewingLocal?priorBook:bookHandle;
            uint32_t key=blood_ios_physical_key(handle,identity.bytes,identity.length);
            if(change[@"unchanged"] && key && (blood_ios_row_policy(handle,key)&7)==1 && LabCanQueue(linked) && ![linked.lab[@"steps"] count] && (viewingLocal || ![self peerUpdate]))change[@"canApply"]=@YES;
            else if(LabDraft(linked,handle,change))change[@"canAdd"]=@YES;
            else if([defaults objectForKey:draftKey])change[@"hasDraft"]=@YES;
        }
    }
    if(priorBook)blood_ios_drop_book(priorBook);
    if(!changes){[self transferError:@"Couldn’t compare the saved text. Check both copies in Recovery Center."];return;}
    LabDifferencesPage *page=[[LabDifferencesPage alloc] initWithStyle:UITableViewStyleInsetGrouped];
    page.changes=changes;
    page.unsent=sent!=nil;
    page.oldSnapshot=!viewingLocal && ([self peerUpdate] || [linked.lab[@"steps"] count] || linked.lab[@"attempt"]);
    if(page.oldSnapshot)page.syncStatus=linked.lab[@"attempt"]?@"Sync unconfirmed":[linked.lab[@"steps"] count]?@"Edits not synced":nil;
    if(sent)page.choiceResult=LabChoiceResult(draft.lab[@"lastChoice"],viewingLocal?old:here);
    page.viewingLocal=viewingLocal;
    __weak Editor *owner=self;page.visit=^{[owner visitSavedCopy:file];};
    page.showShared=^(NSString *identifier,NSString *sourceID,NSArray *wording){
        Editor *e=owner;if(!e)return;
        if(![target isEqual:[defaults stringForKey:latest]]){
            [e transferError:@"The shared copy changed. Compare the latest copy first."];return;
        }
        UIWindow *window=e.view.window;
        if(viewingLocal)[e visitSavedCopy:target];
        dispatch_async(dispatch_get_main_queue(),^{
            Editor *current=(Editor *)window.rootViewController;
            if(![current isKindOfClass:Editor.class] || ![current->local.name isEqual:target])return;
            NSData *bytes=[identifier dataUsingEncoding:NSUTF8StringEncoding];
            uint32_t key=blood_ios_physical_key(current->bookHandle,bytes.bytes,bytes.length),info[4];
            uint32_t source=key?blood_ios_mirror_source(current->bookHandle,key):0;
            BOOL sameSource=sourceID ? source && [[PhysicalID(current->bookHandle,source) dataUsingEncoding:NSUTF8StringEncoding] isEqualToData:[sourceID dataUsingEncoding:NSUTF8StringEncoding]] : !source;
            if(!current->sharedMenu || ![target isEqual:[defaults stringForKey:latest]] || !key || !sameSource || ![[PhysicalID(current->bookHandle,key) dataUsingEncoding:NSUTF8StringEncoding] isEqualToData:bytes] || !blood_ios_scope(current->bookHandle,key,info,4)){
                [current transferError:@"Can’t find that bullet in the shared copy. Your local copy is still saved."];return;
            }
            [current openBranch:info[3] query:nil here:NO source:key places:0 backlinks:NO];
            if(wording){
                if(current->activeRow!=key || !current->field.editable || current->field.markedTextRange ||
                   ![current canQueueStructure] || [current peerUpdate] || [current->local.lab[@"steps"] count] ||
                   [current->field.text compare:wording[1] options:NSLiteralSearch]!=NSOrderedSame){
                    [current showReceipt:@"Check the original first · Nothing changed" key:nil];return;
                }
                [current interacted];
                blood_ios_break_run(current->bookHandle);
                current->typingKind=0;
                current->field.text=wording[0];
                current->field.selectedRange=NSMakeRange([wording[0] length],0);
                [current textViewDidChange:current->field];
                [current highlightRow];
                if(!current->local.unsaved)[current showReceipt:[current->storedText compare:wording[0] options:NSLiteralSearch]==NSOrderedSame?@"Wording applied · Not sent":@"Couldn’t apply this wording" key:nil];
                return;
            }
            if(source && current->activeRow==key){
                [current showReceipt:@"Mirror in shared copy" key:nil action:ViewNotice];
                UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,current->field);
            }
        });
    };
    page.rescue=^(NSDictionary *change){
        Editor *e=owner;if(!e)return;
        UIWindow *window=e.view.window;
        if(![target isEqual:[defaults stringForKey:latest]] || [defaults objectForKey:draftKey]){
            [e transferError:@"Check the shared copy and its Quick add draft first. Your text is still here."];return;
        }
        if(viewingLocal)[e visitSavedCopy:target];
        dispatch_async(dispatch_get_main_queue(),^{
            Editor *current=(Editor *)window.rootViewController;
            if(![current isKindOfClass:Editor.class] || ![current->local.name isEqual:target])return;
            NSDictionary *prefill=LabDraft(current->local,current->bookHandle,change);
            if(!prefill || !current->sharedMenu || ![current canQueueStructure] || ![target isEqual:[defaults stringForKey:latest]]){
                [current transferError:@"Can’t add here. Copy the unsent text from Compare copies instead."];return;
            }
            [defaults setObject:prefill forKey:draftKey];
            [current capture];
        });
    };
    page.reviewed=^{
        Editor *e=owner;if(!e)return;
        NSString *key=[e->originalFile stringByAppendingString:@".labReviews"];
        NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
        NSMutableArray *pending=[[prefs arrayForKey:key] mutableCopy];
        [pending removeObject:file];[prefs setObject:pending forKey:key];
        if(e->sharedMenu)[e updatePendingEdits];
        else [e showLocalReview];
    };
    [self presentViewController:[[UINavigationController alloc] initWithRootViewController:page] animated:YES completion:nil];
}
- (void)visitSavedCopy:(NSString *)file {
    if(field.markedTextRange||local.locked||!IsOutlineCopy(originalFile,file))return;
    [field resignFirstResponder];[self storeRow];
    if(local.unsaved){[self transferError:@"Save your changes before switching copies."];return;}
    [self switchToFile:file];
}
- (BOOL)peerUpdate {return [watch.state isEqual:@"expired"] || [watch.state isEqual:@"changed"];}
- (void)interacted {watch.touched=YES;}
- (BOOL)untouchedCopy:(NSString *)base {
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    // Every automatic switch retains the old copy for recovery. After three
    // switches, offer comparison until the user explicitly opens a new copy.
    NSNumber *depth=local.lab[@"idleDepth"];
    if(depth && ![@[@0,@1,@2] containsObject:depth])return NO;
    // Blurring an editor or undoing to an empty journal is not permission
    // to replace a view. Only a pristine Home view can follow a peer.
    return sharedMenu && !watch.touched && (!watch.state || [watch.state isEqual:@"unchanged"]) && self.view.window.isKeyWindow && !self.presentedViewController &&
        UIApplication.sharedApplication.applicationState==UIApplicationStateActive && !UIAccessibilityIsVoiceOverRunning() &&
        !rootKey && !trail.count && !anchorKey && !activeMirror && !expandedMirrors.count && !outlineQuery && !scribble &&
        !receipt && !switching && !paper.tracking && !paper.decelerating && paper.contentOffset.y<=0 &&
        !field.isFirstResponder && !field.markedTextRange && !field.selectedRange.length && ![self availableHistory] &&
        ![prefs objectForKey:[local.name stringByAppendingString:@".draft"]] && ![prefs boolForKey:[local.name stringByAppendingString:@".pendingSync"]] &&
        ![prefs arrayForKey:[originalFile stringByAppendingString:@".labReviews"]].count &&
        [local.name isEqual:[prefs stringForKey:[originalFile stringByAppendingString:@".latestLab"]]] &&
        LabCanQueue(local) && [base isEqual:local.lab[@"base"]] && local.lab.count==(depth?4:3) &&
        [local.lab[@"steps"] isKindOfClass:NSArray.class] && ![local.lab[@"steps"] count] &&
        [LabNodes(bookHandle) isEqual:local.lab[@"origin"]];
}
- (NSString *)saveSharedCopy:(NSData *)bytes nodes:(NSArray *)incoming ticket:(NSString *)next review:(BOOL)review automatic:(BOOL)automatic {
    if(!incoming)return nil;
    NSString *file=SaveSeparateCopy(originalFile,bytes,nil);
    if(!file)return nil;
    LocalBook *copy=[LocalBook new];
    uint64_t fresh=[copy open:file seed:0];if(!fresh)return nil;
    copy.lab=@{@"base":next,@"origin":incoming,@"steps":@[],@"idleDepth":@(automatic?[local.lab[@"idleDepth"] unsignedIntegerValue]+1:0)};
    [copy save:fresh];blood_ios_drop_book(fresh);if(copy.unsaved || copy.locked)return nil;
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    [prefs setObject:next forKey:[file stringByAppendingString:@".labBase"]];
    [prefs setObject:@"Shared test outline" forKey:[file stringByAppendingString:@".title"]];
    [prefs setObject:file forKey:[originalFile stringByAppendingString:@".latestLab"]];
    if(sharedMenu){
        [prefs setBool:YES forKey:[local.name stringByAppendingString:@".retired"]];
        for(NSString *suffix in @[@".expired",@".labBase",@".pendingSync"])[prefs removeObjectForKey:[local.name stringByAppendingString:suffix]];
        NSString *stamp=[NSDateFormatter localizedStringFromDate:NSDate.date dateStyle:NSDateFormatterShortStyle timeStyle:NSDateFormatterMediumStyle];
        [prefs setObject:[(review?@"Local edits · ":@"Before sync · ") stringByAppendingString:stamp] forKey:[local.name stringByAppendingString:@".title"]];
    }
    return file;
}
- (void)checkPeer {
    if(!sharedMenu || !self.view.window || self.presentedViewController || local.lab[@"attempt"] || local.locked || UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    NSString *base=local.lab[@"base"];
    __weak Editor *owner=self;
    void (^show)(NSString *)=^(NSString *state){
        Editor *e=owner;
        if(!e || !e->sharedMenu || !e.view.window || e.presentedViewController || e->local.lab[@"attempt"] || ![base isEqual:e->local.lab[@"base"]] || UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
        e->watch.state=state;
        [e updatePendingEdits];
        if([e peerUpdate])UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,e->copyMenu.configuration.title);
    };
    [watch check:base received:^(NSString *state){
        Editor *e=owner;
        if(![state isEqual:@"changed"] || ![e untouchedCopy:base]){show(state);return;}
        sqlite3_int64 revision=e->local.revision;
        [e->watch latest:base received:^(NSDictionary *reply){
            Editor *current=owner;
            if(!reply || ![current untouchedCopy:base] || current->local.revision!=revision){show(state);return;}
            NSData *data=[NSJSONSerialization dataWithJSONObject:reply[@"nodes"] options:0 error:nil];
            uint64_t h=data.length?blood_ios_from_json(data.bytes,data.length):0;
            if(!h){show(state);return;}
            NSString *file=[current saveSharedCopy:BookBytes(h) nodes:LabNodes(h) ticket:reply[@"base"] review:NO automatic:YES];
            blood_ios_drop_book(h);
            if(file)[current switchToFile:file];else show(state);
        }];
    }];
}
- (void)updatePendingEdits {
    if([local.lab[@"steps"] count] || [self peerUpdate] || local.lab[@"attempt"]){[self markPendingSync];return;}
    [copyMenu removeTarget:self action:@selector(openLab) forControlEvents:UIControlEventTouchUpInside];
    [self showReviews:[NSUserDefaults.standardUserDefaults arrayForKey:[originalFile stringByAppendingString:@".labReviews"]]];
}
- (void)markPendingSync {
    if(!sharedMenu)return;
    BOOL queued=[local.lab[@"steps"] count] && !local.lab[@"attempt"];
    if(!queued && (![self peerUpdate] || local.lab[@"attempt"]))[NSUserDefaults.standardUserDefaults setBool:YES forKey:[local.name stringByAppendingString:@".pendingSync"]];
    UIButtonConfiguration *config=copyMenu.configuration;
    BOOL expired=[NSUserDefaults.standardUserDefaults boolForKey:[local.name stringByAppendingString:@".expired"]];
    config.title=expired?@"Local only · Review":queued?@"Edits not synced · Review":@"Sync unconfirmed · Review";
    if(!expired && local.lab[@"attempt"] && [[local.lab[@"frozen"][@"commands"] firstObject][@"kind"] isEqual:@"removeMirror"])config.title=@"New edits aren’t syncing · Review";
    config.baseForegroundColor=queued&&!expired?DetailInk():WarningInk();
    config.image=[UIImage systemImageNamed:expired||!queued?@"exclamationmark.circle":@"clock"];
    if([self peerUpdate] && !local.lab[@"attempt"]){
        config.title=[watch.state isEqual:@"expired"]?@"Link expired · Review":queued?@"Both copies changed · Review":@"Synced outline changed · Review";
        config.baseForegroundColor=AccentInk();config.image=[UIImage systemImageNamed:@"arrow.down.circle"];
    }
    copyMenu.configuration=config;
    copyMenu.showsMenuAsPrimaryAction=NO;
    [copyMenu removeTarget:self action:@selector(openLab) forControlEvents:UIControlEventTouchUpInside];
    [copyMenu removeActionForIdentifier:@"reviewLocal" forControlEvents:UIControlEventTouchUpInside];
    [copyMenu addTarget:self action:@selector(openLab) forControlEvents:UIControlEventTouchUpInside];
    copyMenu.accessibilityHint=queued||expired?@"Opens sync review.":@"Sync unconfirmed. Review the earlier request before sending any more edits.";
    if([self peerUpdate] && !local.lab[@"attempt"])copyMenu.accessibilityHint=@"Compare versions without sending edits.";
    __weak Editor *owner=self;
    NSMutableArray *choices=[NSMutableArray array];
    for(NSString *file in [NSUserDefaults.standardUserDefaults arrayForKey:[originalFile stringByAppendingString:@".labReviews"]])if(IsOutlineCopy(originalFile,file)){
        [choices addObject:[UIAction actionWithTitle:CopyTitle(file) image:[UIImage systemImageNamed:@"doc.text"] identifier:nil handler:^(UIAction *a){[owner compareSavedCopy:file];}]];
    }
    if(choices.count){
        UIAction *review=[UIAction actionWithTitle:@"Review shared outline" image:config.image identifier:nil handler:^(UIAction *a){[owner openLab];}];
        copyMenu.menu=[UIMenu menuWithChildren:@[review,[UIMenu menuWithTitle:@"Compare earlier copies" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:choices]]];
        copyMenu.showsMenuAsPrimaryAction=YES;
        [copyMenu removeTarget:self action:@selector(openLab) forControlEvents:UIControlEventTouchUpInside];
        copyMenu.accessibilityHint=@"Review the shared outline or compare an earlier local copy.";
    }else copyMenu.menu=sharedMenu;
    copyMenu.accessibilityCustomActions=@[[[UIAccessibilityCustomAction alloc] initWithName:@"Recovery Center" actionHandler:^BOOL(UIAccessibilityCustomAction *action){
        [owner openRecovery];return YES;
    }]];
}
- (void)openLab {
    [self openLabRemoving:0];
}
- (void)openLabRemoving:(uint32_t)mirrorKey {
    if(field.markedTextRange||local.locked||self.presentedViewController)return;
    if(scribble){[self showReceipt:@"Turn off Scribble to review sync" key:nil];return;}
    BOOL editing=field.isFirstResponder;
    NSRange selection=field.selectedRange;
    uint32_t editedRow=activeRow;
    [field resignFirstResponder];[self storeRow];
    if(local.unsaved){[self transferError:@"Save your local changes before syncing."];return;}
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    NSString *key=[local.name stringByAppendingString:@".labBase"];
    NSString *base=snapshotMode?[prefs stringForKey:key]:nil;
    NSString *latestKey=[originalFile stringByAppendingString:@".latestLab"];
    NSString *latest=[prefs stringForKey:latestKey];
    if(mirrorKey && (!sharedMenu || !base || ![local.name isEqual:latest] || ![self canQueueStructure] || [local.lab[@"steps"] count] || [self peerUpdate])){
        [self showReceipt:@"Review pending changes first" key:nil action:ReviewSync];return;
    }
    if(!base && IsOutlineCopy(originalFile,latest) && [prefs stringForKey:[latest stringByAppendingString:@".labBase"]]){[self visitSavedCopy:latest];return;}
    LabReview *page=[[LabReview alloc] initWithStyle:UITableViewStyleInsetGrouped];
    __weak Editor *owner=self;
    page.resumeEditor=^{
        Editor *e=owner;
        if(!e || !e.view.window || e.presentedViewController)return;
        if(UIAccessibilityIsVoiceOverRunning()){UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification,e->copyMenu);return;}
        if(editing && editedRow==e->activeRow && e->field.editable && selection.location!=NSNotFound && NSMaxRange(selection)<=e->field.text.length){
            [e->field becomeFirstResponder];e->field.selectedRange=selection;
        }
    };
    NSString *expiredKey=[local.name stringByAppendingString:@".expired"];
    page.peerChanged=[self peerUpdate];
    page.needsReopen=base && ([prefs boolForKey:expiredKey] || ([watch.state isEqual:@"expired"] && !local.lab[@"attempt"]));
    page.expired=^{[prefs setBool:YES forKey:expiredKey];[owner markPendingSync];};
    NSData *before=BookBytes(bookHandle);
    if(!before.length){[self transferError:@"Couldn’t read the current outline."];return;}
    NSArray *nodes=base?LabNodes(bookHandle):nil;
    if(base){
        if(![nodes isKindOfClass:NSArray.class]){[self transferError:@"Couldn’t verify this outline."];return;}
        NSDictionary *lab=local.lab,*move=lab[@"move"],*frozen=lab[@"frozen"];
        page.retrying=[lab[@"attempt"] boolValue];
        page.checkingChoice=lab[@"lastChoice"]?:([lab[@"checkingChoice"] boolValue]?@{}:nil);
        page.captionBook=bookHandle;
        // A legacy attempt without its original payload must never substitute
        // the currently open book. Open a separate copy without sending edits.
        if(lab[@"invalid"] || ![base isEqual:lab[@"base"]] || (page.retrying && !frozen))page.needsReopen=YES;
        page.input=frozen?:@{@"client":@"ios",@"action":@"sync",@"base":base,@"nodes":nodes};
        NSDictionary *removal=[frozen[@"commands"] count]==1 ? [frozen[@"commands"] firstObject] : nil;
        if(![removal[@"kind"] isEqual:@"removeMirror"])removal=nil;
        if(mirrorKey){
            // Preview against a throwaway Blood book. Cancel leaves the live
            // mirror, history and sync journal exactly as they were.
            NSString *identifier=PhysicalID(bookHandle,mirrorKey);
            uint32_t source=blood_ios_mirror_source(bookHandle,mirrorKey),pos[4]={0};
            NSString *sourceID=source?PhysicalID(bookHandle,source):nil;
            uint64_t staged=blood_ios_restore(before.bytes,before.length);
            NSArray *projected=staged && identifier && sourceID && blood_ios_mirror_source(staged,mirrorKey)==source &&
                blood_ios_delete(staged,mirrorKey,0,true,pos,4)?LabNodes(staged):nil;
            if(staged)blood_ios_drop_book(staged);
            if(!projected || projected.count+1!=nodes.count || LabRow(projected,identifier) || !LabRow(projected,sourceID)){
                UIAlertController *notice=[UIAlertController alertControllerWithTitle:@"Can’t remove this mirror" message:@"Check for links and locks. Nothing was sent." preferredStyle:UIAlertControllerStyleAlert];
                [notice addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
                [self presentViewController:notice animated:YES completion:nil];return;
            }
            removal=@{@"kind":@"removeMirror",@"id":identifier,@"sourceId":sourceID};
            page.input=@{@"client":@"ios",@"action":@"sync",@"base":base,@"nodes":projected,@"commands":@[removal]};
        }
        if(frozen){
            if(![base isEqual:frozen[@"base"]] || ![frozen[@"nodes"] isKindOfClass:NSArray.class])page.needsReopen=YES;
            else {
                // A reviewed removal never changed the local book. Only edits
                // since the request count as private work on a retry.
                NSArray *changes=LabDifferences(removal?lab[@"origin"]:frozen[@"nodes"],LabComparisonRows(bookHandle),nil,LabComparisonCommands(lab));
                if(!changes)page.needsReopen=YES;
                page.laterEdits=changes.count>0;
                page.drafts=changes;
            }
        }
        BOOL completion=NO;
        for(NSDictionary *step in lab[@"steps"])if(step[@"completed"])completion=YES;
        if(removal){
            NSDictionary *row=LabRow(lab[@"origin"],removal[@"id"]);
            if(!row || ![row[@"mirrorOf"] isEqual:removal[@"sourceId"]] || [lab[@"steps"] count])page.needsReopen=YES;
            else {
                page.steps=@[removal];
                page.moveSummary=LabMirrorLocation(lab[@"origin"],row);
            }
        }else if(completion || (move && !lab[@"undone"])){
            NSMutableArray *sequence=[NSMutableArray array];
            for(NSDictionary *step in lab[@"steps"]){
                if([step[@"kind"] isEqual:@"outdent"])[sequence addObject:@{@"kind":@"outdent",@"id":step[@"id"]}];
                else if(step[@"beforeId"])[sequence addObject:@{@"kind":@"move",@"id":step[@"id"],@"to":step[@"to"],@"before":step[@"beforeId"]}];
                else {NSMutableDictionary *command=step.mutableCopy;[command removeObjectsForKeys:@[@"before",@"destination"]];[sequence addObject:command];}
            }
            page.input=frozen?:@{@"client":@"ios",@"action":@"sync",@"base":base,@"nodes":nodes,@"commands":sequence};
            if([sequence isEqual:page.input[@"commands"]])page.steps=lab[@"steps"];
            else page.needsReopen=YES;
            NSString *label=QuickAddPreview(LabPreview(LabRow(page.input[@"nodes"],move[@"id"])[@"text"]?:@""),36);
            page.inserting=[move[@"kind"] isEqual:@"insert"];
            NSString *to=QuickAddPreview(LabPreview(LabRow(page.input[@"nodes"],move[@"parentId"]?:move[@"to"])[@"text"]?:@"Home"),36);
            if(move[@"destination"] && (!frozen || [LabRow(nodes,move[@"to"])[@"text"] isEqual:LabRow(frozen[@"nodes"],move[@"to"])[@"text"]]))to=QuickAddPreview(LabPreview([self titleForKey:[move[@"destination"] unsignedIntValue]]),36);
            page.moveSummary=[NSString stringWithFormat:@"Move “%@” to %@",label,to];
            if(move[@"beforeId"])page.moveSummary=move[@"beforeId"]==NSNull.null?@"Indent bullet":@"Change bullet order";
            if(completion)page.moveSummary=@"Update completion";
            if([move[@"kind"] isEqual:@"mirror"])page.moveSummary=@"Create a mirror";
            if([move[@"kind"] isEqual:@"split"])page.moveSummary=move[@"firstChild"]?@"Add first child":@"Split bullet";
            if(page.inserting)page.moveSummary=[NSString stringWithFormat:@"Add “%@” to %@",QuickAddPreview(LabPreview(move[@"text"]),44),to];
            if(move[@"after"]){
                NSString *after=QuickAddPreview(LabPreview(LabRow(page.input[@"nodes"],move[@"after"])[@"text"]),36);
                page.outdent=YES;
                NSString *location=[NSString stringWithFormat:@"After “%@” in %@",after,to];
                for(NSDictionary *row in page.input[@"nodes"])if([row[@"mirrorOf"] isEqual:move[@"after"]]){
                    location=[NSString stringWithFormat:@"After the source “%@” in %@%@",after,to,[row[@"prevSiblingId"] isEqual:move[@"id"]]?@", before its mirror":@""];
                    if([row[@"prevSiblingId"] isEqual:move[@"id"]])break;
                }
                page.moveSummary=[NSString stringWithFormat:@"Outdent “%@”\n%@",label,location];
            }
        }else {
            // Text sync submits final values, not the intermediate keystrokes
            // recorded when the writer went back and forth between bullets.
            NSMutableSet *seen=[NSMutableSet set];
            NSMutableArray *edits=[NSMutableArray array];
            for(NSDictionary *step in lab[@"steps"]){
                NSData *identity=[step[@"id"] dataUsingEncoding:NSUTF8StringEncoding];
                if([seen containsObject:identity])continue;
                [seen addObject:identity];
                NSString *text=LabRow(page.input[@"nodes"],step[@"id"])[@"text"];
                if(!text || ![step[@"kind"] isEqual:@"text"]){page.needsReopen=YES;break;}
                if([step[@"before"] compare:text options:NSLiteralSearch]!=NSOrderedSame)
                    [edits addObject:@{@"kind":@"text",@"id":step[@"id"],@"before":step[@"before"],@"text":text}];
            }
            page.steps=edits;
        }
    }else page.input=@{@"client":@"ios",@"action":@"open"};
    BOOL later=page.laterEdits;
    page.persistRequest=^BOOL(NSDictionary *payload,NSDictionary *decision){
        Editor *e=owner;if(!e || e->local.locked || ![before isEqual:BookBytes(e->bookHandle)])return NO;
        if(e->local.lab && !e->local.lab[@"attempt"]){
            NSMutableDictionary *journal=e->local.lab.mutableCopy;journal[@"attempt"]=@YES;
            journal[@"frozen"]=payload.copy;
            e->local.lab=journal;
            [e saveOutline];
        }else if(decision!=e->local.lab[@"lastChoice"] || e->local.lab[@"checkingChoice"]){
            // Recheck the original submission after interruption. Never replay
            // a destructive choice against a new version of the shared note.
            NSMutableDictionary *journal=e->local.lab.mutableCopy;
            [journal removeObjectForKey:@"checkingChoice"];
            journal[@"lastChoice"]=decision;e->local.lab=journal;
            [e saveOutline];
        }else if(e->local.unsaved)[e saveOutline];
        [e markPendingSync];return !e->local.unsaved;
    };
    page.install=^BOOL(NSData *data,NSString *next,BOOL reopened){
        Editor *e=owner;
        if(!e||!e.view.window||e->local.unsaved||![before isEqual:BookBytes(e->bookHandle)])return NO;
        uint64_t h=data.length?blood_ios_from_json(data.bytes,data.length):0;
        if(!h)return NO;
        NSArray *incoming=LabNodes(h);
        NSDictionary *journal=e->local.lab;
        NSString *result=reopened?nil:LabChoiceResult(journal[@"lastChoice"],incoming);
        NSDictionary *step=[journal[@"frozen"][@"commands"] firstObject];
        if(!reopened && [step[@"kind"] isEqual:@"removeMirror"]){
            if(!incoming || LabRow(incoming,step[@"id"]) || !LabRow(incoming,step[@"sourceId"])){blood_ios_drop_book(h);return NO;}
            result=later?@"Mirror removed only from shared copy":@"Mirror removed · Original kept";
        }
        NSArray *differences=reopened||later?LabDifferences(nodes,incoming,reopened?nil:journal[@"frozen"][@"nodes"],reopened?journal[@"frozen"][@"commands"]:LabComparisonCommands(journal)):nil;
        BOOL review=(reopened||later) && (!differences || differences.count);
        NSData *bytes=BookBytes(h);blood_ios_drop_book(h);
        NSString *file=[e saveSharedCopy:bytes nodes:incoming ticket:next review:review automatic:NO];
        if(!file)return NO;
        if(base && review){
            if(later && !reopened)[prefs setBool:YES forKey:[e->local.name stringByAppendingString:@".unsent"]];
            NSString *reviews=[e->originalFile stringByAppendingString:@".labReviews"];
            NSMutableArray *list=[[prefs arrayForKey:reviews] mutableCopy]?:[NSMutableArray array];
            [list removeObject:e->local.name];[list insertObject:e->local.name atIndex:0];[prefs setObject:list forKey:reviews];
        }
        [e dismissViewControllerAnimated:YES completion:^{
            if(later && !reopened && review){
                [e showLocalReview];[e showReceipt:result?:@"Shared copy checked · Newer edits stayed here" key:nil];
                return;
            }
            UIWindow *window=e.view.window;[e switchToFile:file];
            Editor *current=(Editor *)window.rootViewController;
            if(base && !reopened && !later && [current isKindOfClass:Editor.class] && [current->local.name isEqual:file])
                [current showReceipt:result?:@"Synced · Previous copies" key:nil];
        }];
        return YES;
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:page];
    if(page.steps.count>1 && self.traitCollection.horizontalSizeClass==UIUserInterfaceSizeClassRegular){
        nav.modalPresentationStyle=UIModalPresentationFormSheet;
        nav.preferredContentSize=CGSizeMake(580,900);
    }
    nav.sheetPresentationController.detents=@[UISheetPresentationControllerDetent.mediumDetent,UISheetPresentationControllerDetent.largeDetent];
    if(page.laterEdits || page.steps.count)nav.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    nav.presentationController.delegate=page;
    [self presentViewController:nav animated:YES completion:nil];
}
#endif
- (void)selectThrough:(uint32_t)key {
    if (field.markedTextRange || key==rootKey) return;
    if(snapshotMode){[self toggleBranch:key];return;}
    if (!anchorKey) {
        [self storeRow]; [field resignFirstResponder];
        anchorKey=key; [self becomeFirstResponder];
    }
    edgeKey=key; pageTools.hidden=YES; selectionTools.hidden=NO;
    [self rebuildRows]; [UIMenuSystem.mainSystem setNeedsRebuild];
}
- (BOOL)canBecomeFirstResponder { return anchorKey!=0; }
- (void)endSelection {
    selectionFromEditor=NO;
    if(selectedBranches){
        selectedBranches=nil;field.userInteractionEnabled=YES;field.accessibilityElementsHidden=NO;
        arrangeButtons.hidden=YES;selectionButtons.hidden=NO;
        timerButton.enabled=YES;weekStrip.userInteractionEnabled=YES;weekStrip.accessibilityElementsHidden=NO;
        [self updateStatus];
    }
    anchorKey=edgeKey=0; [self resignFirstResponder];
    pageTools.hidden=NO; selectionTools.hidden=YES; [self rebuildRows];
    [UIMenuSystem.mainSystem setNeedsRebuild];
}
- (void)trackDrop {
    CGPoint pt=[pickup locationInView:paper];
    destination=0; dropLine.hidden=YES;
    movingRows.center=CGPointMake(MIN(paper.bounds.size.width-72,MAX(72,pt.x)),MAX(paper.contentOffset.y+18,pt.y-42));
    if (!CGRectContainsPoint(paper.bounds,pt)) return;
    const uint32_t *idx=rowIndex.bytes;
    CGFloat y=0;
    for(uint32_t i=scope[0];i<scope[1];i=idx[4*i]!=rootKey && idx[4*i+2]?idx[4*i+3]:i+1){
        uint32_t key=idx[4*i],depth=idx[4*i+1]-scope[2];
        CGFloat height=MAX(RowMinimum,heights[@(key)].doubleValue),x=29+MIN(6,depth)*18;
        if(pt.y>=y+height && i+1<scope[1]){y+=height; continue;}
        if(key==rootKey)return;
        BOOL below=pt.y>=y+height/2;
        BOOL child=below && (pt.x>x+34 || (!idx[4*i+2] && idx[4*i+3]>i+1));
        placement=child?3:below?2:1;
        if(!blood_ios_can_move(bookHandle,anchorKey?:picked,edgeKey?:picked,key,placement))return;
        destination=key; if(child && depth<6)x+=18;
        dropLine.frame=CGRectMake(x-4,(below?y+height:y)-1.5,paper.bounds.size.width-x-12,3);
        dropLine.hidden=NO; [paper bringSubviewToFront:dropLine]; [paper bringSubviewToFront:movingRows];
        return;
    }
}
- (void)holdBullet:(UILongPressGestureRecognizer *)g {
    if(g.state==UIGestureRecognizerStateBegan){
        [self storeRow]; startPoint=[g locationInView:self.view];
        [[UIImpactFeedbackGenerator new] impactOccurred];
        return;
    }
    if(g.state==UIGestureRecognizerStateChanged){
        CGPoint pt=[g locationInView:self.view];
        if(!movingRows){
            if(hypot(pt.x-startPoint.x,pt.y-startPoint.y)<6)return;
            uint32_t span[2],n=blood_ios_selection(bookHandle,anchorKey?:picked,edgeKey?:picked,span,2);
            movingRows=[[UILabel alloc] initWithFrame:CGRectMake(0,0,136,34)];
            movingRows.text=[NSString stringWithFormat:@"Move %u %@",n,n==1?@"bullet":@"bullets"];
            movingRows.font=[UIFont boldSystemFontOfSize:15]; movingRows.textAlignment=NSTextAlignmentCenter;
            movingRows.backgroundColor=Palette(0xd1e2f9,0x294668); movingRows.layer.cornerRadius=17; movingRows.clipsToBounds=YES;
            dropLine=[UIView new]; dropLine.backgroundColor=AccentInk(); dropLine.layer.cornerRadius=1.5;
            [paper addSubview:dropLine]; [paper addSubview:movingRows];
            __weak Editor *weak=self;
            edgeScroll=[NSTimer scheduledTimerWithTimeInterval:.035 repeats:YES block:^(NSTimer *timer){
                Editor *e=weak; if(!e){[timer invalidate];return;}
                UIScrollView *s=e->paper; CGFloat y=[e->pickup locationInView:s].y-s.contentOffset.y;
                if(y<0||y>s.bounds.size.height)return;
                CGFloat shift=y<36?-12:y>s.bounds.size.height-36?12:0;
                if(shift){s.contentOffset=CGPointMake(0,MAX(0,MIN(s.contentSize.height-s.bounds.size.height,s.contentOffset.y+shift)));[e trackDrop];}
            }];
        }
        [self trackDrop]; return;
    }
    [edgeScroll invalidate]; edgeScroll=nil;
    BOOL drag=movingRows!=nil;
    if(drag && g.state==UIGestureRecognizerStateEnded)[self trackDrop];
    [movingRows removeFromSuperview]; movingRows=nil; [dropLine removeFromSuperview]; dropLine=nil;
    if(g.state!=UIGestureRecognizerStateEnded || field.markedTextRange)return;
    if(!drag){[self selectThrough:picked];return;}
    if(!destination)return;
    uint32_t key=blood_ios_move(bookHandle,anchorKey?:picked,edgeKey?:picked,destination,placement);
    if(!key)return;
    [self saveOutline];
    if(anchorKey){anchorKey=edgeKey=0;[self resignFirstResponder];pageTools.hidden=NO;selectionTools.hidden=YES;}
    [self loadRow:key selection:NSMakeRange(0,0)];
    [self showActiveRow];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Moved");
}
- (void)selectionAction:(int)index {
    if (!anchorKey) return;
    if (index==4) { [self endSelection]; [field becomeFirstResponder]; return; }
    if (index<2) {
        uint16_t empty=0;
        uint32_t length=blood_ios_copy_block(bookHandle,anchorKey,edgeKey,&empty,0);
        if (!length || length>1048576) { selectionCount.text=@"Too large"; return; }
        NSMutableData *data=[NSMutableData dataWithLength:2*length];
        if (blood_ios_copy_block(bookHandle,anchorKey,edgeKey,data.mutableBytes,length)!=length) return;
        NSString *value=[[NSString alloc] initWithCharacters:data.bytes length:length];
        cutToken=index?[NSUUID.UUID.UUIDString dataUsingEncoding:NSUTF8StringEncoding]:nil;
        NSMutableDictionary *item=[@{@"public.utf8-plain-text":value} mutableCopy];
        if(cutToken)item[@"dev.dotflowy.local-cut"]=cutToken;
        UIPasteboard.generalPasteboard.items=@[item];
        if (![UIPasteboard.generalPasteboard.string isEqual:value]) { selectionCount.text=@"Copy failed"; return; }
        if (!index) { blood_ios_forget_cut(bookHandle); [self endSelection]; return; }
    }
    [self blockAction:index==2?2:index==1?4:1 text:index==2?UIPasteboard.generalPasteboard.string:@""];
}
- (BOOL)blockAction:(uint32_t)action text:(NSString *)text {
    if (!anchorKey && activeRow==rootKey) return NO;
    if (field.markedTextRange || ((action==2||action==3) && !text.length) || text.length>1048576) { selectionCount.text=@"Cannot paste"; return NO; }
    if ((action==2||action==3) && cutToken) {
        NSData *marker=[UIPasteboard.generalPasteboard dataForPasteboardType:@"dev.dotflowy.local-cut"];
        if(![marker isEqual:cutToken])blood_ios_forget_cut(bookHandle);
    }
    [self storeRow];
    NSData *data=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding]; uint16_t blank=0;
    NSRange r=(!anchorKey || anchorKey==activeRow)?field.selectedRange:NSMakeRange(0,0);
    uint32_t pos[4]={r.location,NSMaxRange(r),0,0};
    uint32_t key=blood_ios_block(bookHandle,anchorKey?:activeRow,edgeKey?:activeRow,action,data.bytes?:&blank,data.length/2,pos,4);
    if (!key) { selectionCount.text=@"Cannot paste"; [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeWarning]; return NO; }
    [self saveOutline];
    if (anchorKey) { anchorKey=edgeKey=0; [self resignFirstResponder]; pageTools.hidden=NO; selectionTools.hidden=YES; }
    [self loadRow:key selection:NSMakeRange(pos[2],pos[3]-pos[2])];
    [field becomeFirstResponder]; [self revealCaret]; return YES;
}
- (BOOL)pasteMarkdown:(NSString *)text range:(NSRange)range literal:(BOOL)literal {
    if(!activeRow || (!literal && ![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length))return NO;
    if(!field.editable || field.markedTextRange || local.locked || switching || anchorKey)return YES;
    NSString *source=field.text;
    uint32_t row=activeRow,mirror=activeMirror;
    BOOL (^refuse)(NSString *,NSNumber *)=^BOOL(NSString *hint,NSNumber *target){
        [self showReceipt:hint key:target];
        [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeWarning];
        // UIKit collapses the delegate's returned range even when no text
        // landed. Restore only that specific collapse, never a later edit.
        if(range.length)dispatch_async(dispatch_get_main_queue(),^{
            if(self->activeRow!=row || self->activeMirror!=mirror || !self->field.isFirstResponder || self->field.markedTextRange ||
               !NSEqualRanges(self->field.selectedRange,NSMakeRange(NSMaxRange(range),0)) || ![source isEqual:self->field.text])return;
            self->field.selectedRange=range;
        });
        return YES;
    };
    if(mirror && (!mirrorPath.length || mirrorPath.length>256*sizeof(uint32_t)))return refuse(@"Open the source to paste bullets",@(row));
    if(text.length>10485760)return refuse(@"Paste a smaller section",nil);
    [self storeRow];
    if(local.unsaved || ![source isEqual:storedText])return refuse(@"Save your changes before pasting",nil);
    NSData *data=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    const uint16_t *units=data.bytes;
    NSUInteger count=0;
    for(NSUInteger i=0;i<data.length/2 && count<49999;i++)if(units[i]=='\n')count++;
    NSMutableData *ids=[NSMutableData dataWithCapacity:36*count];
    for(NSUInteger i=0;i<count;i++)[ids appendData:[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSASCIIStringEncoding]];
    uint32_t pos[261]={range.location,NSMaxRange(range),0,0},length=4;
    if(mirror || blood_ios_mirror_source(bookHandle,row)){
        pos[length++]=mirror?:row;
        if(mirror){[mirrorPath getBytes:pos+length length:mirrorPath.length];length+=mirrorPath.length/4;}
    }
    uint32_t flags=(!mirror && row==rootKey?1:0)|(literal?2:0);
    uint32_t focus=count?blood_ios_paste_markdown(bookHandle,row,flags,units,data.length/2,ids.bytes,ids.length,(uint64_t)(NSDate.date.timeIntervalSince1970*1000),pos,length):0;
    if(!focus){
        NSArray *reason=@[@"Change the selection.",@"Limit: 50,000 bullets.",@"One line is too long.",@"This branch is locked.",@"This outline is full.",@"Keep the attachment intact.",@"Try a smaller section."];
        NSString *hint=reason[pos[2]<reason.count?pos[2]:0];
        return refuse([hint stringByAppendingString:@" Nothing pasted."],nil);
    }
    [self clearReceipt];[self saveOutline];
    [self loadPaste:focus selection:NSMakeRange(pos[2],0) undone:NO];
    [field becomeFirstResponder];[self revealCaret];
    return YES;
}
- (void)loadPaste:(uint32_t)tail selection:(NSRange)selection undone:(BOOL)undone {
    // Paste allocates consecutive physical keys ending at the tail, even
    // when the original children separate the inserts in display order.
    uint32_t history[259]={0},anchor=blood_ios_paste_history(bookHandle,undone,history,259);
    if(!anchor){[self loadRow:tail selection:selection];return;}
    uint32_t added=history[0],length=history[1],owner=history[2];
    activeMirror=0;mirrorPath=nil;
    [self indexRowsKeeping:owner?:anchor];
    if(owner && [visibleKeys containsObject:@(owner)]){
        // A hidden tail must never become an invisible text input. Prefer
        // the last visible insert in this occurrence, then its anchor.
        uint32_t records[1280],path[256];
        uint32_t n=expandedMirrors[@(owner)]?blood_ios_mirror_children(bookHandle,owner,records,1280):0;
        const uint32_t *completed=completedRows.bytes;
        NSUInteger prefix=length>1?length-2:0;
        uint32_t target=owner;
        BOOL exact=(undone || !added) && owner==anchor;
        for(uint32_t i=0;i<n;i++){
            const uint32_t *item=records+5*i;
            path[item[3]]=item[0];
            if((item[4]&4) || (hideCompleted && ((item[4]&8) || completed[item[2]])))continue;
            if(item[3]<prefix || memcmp(path,history+3,prefix*4))continue;
            BOOL original=item[3]+2==length && item[0]==history[length+1];
            if(!original){
                if(undone || item[0]>tail || tail-item[0]>=added)continue;
                // Children must be below the edited instance, not a second
                // mirror of the same heading earlier in this projection.
                if(length>1 && item[3]>prefix && path[prefix]!=history[length+1] && path[prefix]<tail-added+1)continue;
            }
            target=item[1];exact=undone || !added || target==tail;
            activeMirror=owner;mirrorPath=[NSData dataWithBytes:path length:(item[3]+1)*4];
            if(exact)break;
        }
        [self loadRow:target selection:exact?selection:NSMakeRange(NSNotFound,0)];
        if(!exact && !local.unsaved)[self showReceipt:undone?@"The edited bullet is hidden in this view.":@"The end of the paste is hidden in this view." key:nil action:ViewNotice];
        return;
    }
    if(undone || !added){[self loadRow:anchor selection:selection];return;}
    [self leaveZoomIfOutside:tail];
    if([visibleKeys containsObject:@(tail)]){
        [self loadRow:tail selection:selection];return;
    }
    uint32_t last=0;
    for(NSNumber *item in visibleKeys.reverseObjectEnumerator){
        uint32_t key=item.unsignedIntValue;
        if(key<=tail && tail-key<added){last=key;break;}
    }
    [self loadRow:last?:anchor selection:NSMakeRange(NSNotFound,0)];
    if(!last && !local.unsaved)[self showReceipt:@"Pasted bullets are hidden in this view." key:nil action:ViewNotice];
}
- (NSDictionary *)titles {
    NSMutableDictionary *names = [@{@0:@"Home"} mutableCopy];
    NSMutableData *buf = [NSMutableData dataWithLength:2*maxUnits];
    for (uint32_t i=0;;i++) {
        uint32_t data[5];
        uint32_t key = blood_ios_row(bookHandle,i,true,buf.mutableBytes,maxUnits,data,5);
        if (!key) break;
        names[@(key)] = [[NSString alloc] initWithCharacters:buf.bytes length:data[0]];
    }
    return names;
}
- (void)storeFocus {
    if(!local||local.locked)return;
    NSString *key=[local.name stringByAppendingString:@".focus"];
    if(!focusState[0]){[NSUserDefaults.standardUserDefaults removeObjectForKey:key];return;}
    [NSUserDefaults.standardUserDefaults setObject:@{@"clock":[NSData dataWithBytes:focusState length:sizeof focusState],@"minutes":@(focusMinutes),@"reflection":reflection?:@"",@"day":@(focusDay),@"source":focusSourceID?:@"",@"place":@(focusPlace),@"placeID":focusPlaceID?:@"",@"session":focusSessionID} forKey:key];
}
- (void)restoreFocus {
    NSDictionary *state=[NSUserDefaults.standardUserDefaults dictionaryForKey:[local.name stringByAppendingString:@".focus"]];
    NSData *clock=state[@"clock"];
    if(![clock isKindOfClass:NSData.class]||clock.length!=sizeof focusState)return;
    uint32_t saved[11];[clock getBytes:saved length:sizeof saved];
    if(!saved[0]||saved[0]>4||!saved[7]||!saved[3]||saved[4]>1||!saved[1])return;
    if(![state[@"minutes"] isKindOfClass:NSNumber.class]||![state[@"reflection"] isKindOfClass:NSString.class])return;
    focusSessionID=[state[@"session"] isKindOfClass:NSString.class]?state[@"session"]:NSUUID.UUID.UUIDString;
    if([local.savedSession isEqual:focusSessionID]){[self storeFocus];return;}
    focusPlace=[state[@"place"] unsignedIntValue];focusPlaceID=state[@"placeID"];
    focusMinutes=[state[@"minutes"] unsignedIntValue];if(!focusMinutes||focusMinutes>(saved[4]?240:1440))return;
    focusDay=[state[@"day"] unsignedIntValue]?:[self calendarKey:NSDate.date];
    if(snapshotMode){
        uint32_t upgraded=blood_ios_upgrade_key(bookHandle,saved[7]);
        if(upgraded)saved[7]=blood_ios_mirror_source(bookHandle,upgraded)?:upgraded;
        focusSourceID=[state[@"source"] length]?state[@"source"]:PhysicalID(bookHandle,saved[7]);
        if(saved[0]!=4 && ![self focusSourceMatches:saved[7]])return;
    }
    if(![self titleForKey:saved[7]] && saved[0]!=4)return;
    memcpy(focusState,saved,sizeof saved);reflection=state[@"reflection"];
    [self tick:0];
    [self storeFocus];
}
- (void)tick:(uint32_t)action {
    uint32_t now = NSDate.date.timeIntervalSince1970;
    uint32_t oldPhase=focusState[0],target=focusState[7];
    uint32_t phase = blood_ios_clock(focusState,11,action,now,focusMinutes);
    if (action==1 || action==2) {
        focusState[7]=target;
        focusSessionID=NSUUID.UUID.UUIDString;
        focusDay=[self calendarKey:NSDate.date];
        focusSourceID=snapshotMode?PhysicalID(bookHandle,target):nil;
    }
    if(!phase){reflection=nil;focusSourceID=nil;focusPlaceID=nil;focusPlace=0;focusSessionID=nil;}
    if(action||oldPhase!=phase)[self storeFocus];
    if(action)UpdateFocusAlerts(local.name?:@"preview",focusState,focusMinutes);
    BOOL running=(phase==1||phase==2)&&!focusState[2];
    if (running && !ticker) {
        __weak Editor *owner=self;
        ticker=[NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *t){[owner tick:0];}];
    }
    NSInteger left=(NSInteger)focusState[1]-(focusState[2] ?: now);
    BOOL expired=phase==1&&!focusState[4]&&left<=0;
    if(phase==1 && !focusAudio)focusAudio=[FocusAudio new];
    focusAudio.working=phase==1 && running && !expired;
    if(!phase||phase==4)focusAudio=nil;
    BOOL boundary=!action && ticker && ((expired&&!overtime)||oldPhase!=phase);
    if(FocusCues() && (boundary || (action==4 && oldPhase!=4 && phase==4)) && UIApplication.sharedApplication.applicationState==UIApplicationStateActive){
        NSString *name=action==4?@"success":phase==3?@"ready":@"attention";
        NSURL *url=[NSBundle.mainBundle URLForResource:name withExtension:@"wav"];
        if(url && [AVAudioSession.sharedInstance setCategory:AVAudioSessionCategoryAmbient error:nil]){
            focusChime=[[AVAudioPlayer alloc] initWithContentsOfURL:url error:nil];[focusChime play];
        }
    }
    if(boundary){
        [[[UINotificationFeedbackGenerator alloc] init] notificationOccurred:UINotificationFeedbackTypeSuccess];
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,expired?@"Time is up":phase==2?@"Break started":@"Break over");
    }
    if (!running) { [ticker invalidate]; ticker=nil; }
    BOOL changedPhase=oldPhase!=phase||expired!=overtime;
    overtime=expired;
    long seconds=labs(left);
    NSString *time=seconds>=3600?[NSString stringWithFormat:@"%ld:%02ld:%02ld",seconds/3600,seconds/60%60,seconds%60]:[NSString stringWithFormat:@"%ld:%02ld",seconds/60,seconds%60];
    NSString *title=phase==0?@"Focus":phase==3?@"Ready":phase==4?@"Reflect":expired?@"Time is up":time;
    UIButtonConfiguration *config=timerButton.configuration;
    config.image=focusState[2]?[UIImage systemImageNamed:@"pause.fill"]:phase==2?[UIImage systemImageNamed:@"cup.and.saucer"]:nil;
    config.baseForegroundColor=expired?WarningInk():focusState[2]?UIColor.secondaryLabelColor:UIColor.labelColor;
    config.imagePadding=4;
    config.contentInsets=NSDirectionalEdgeInsetsMake(0,10,0,10);
    config.title=focusSubject.length?[NSString stringWithFormat:@"%@   ·   %@",title,focusSubject]:title;
    config.titleLineBreakMode=NSLineBreakByTruncatingTail;
    timerButton.configuration=config;
    timerButton.accessibilityLabel=phase==2?(focusState[2]?@"Break paused":@"Break"):(focusState[2]?@"Focus paused":@"Focus");
    timerButton.accessibilityValue=expired?[@"Time is up, overtime " stringByAppendingString:time]:title;
    timerButton.largeContentTitle=title;
    if(timerButton.hidden!=!phase || changedPhase){
        timerButton.hidden=!phase;
        if(local)[self updateStatus];else pageTop.constant=phase?111:61;
        [self updatePath];[self rebuildRows];
    }
    UIAlertController *panel=clockPanel;
    if(!action && panel && self.presentedViewController==panel && !panel.isBeingDismissed){
        if(changedPhase){
            clockPanel=nil;
            [panel dismissViewControllerAnimated:NO completion:^{[self focusOptions];}];
        }else panel.message=[self clockMessage];
    }
}
- (NSString *)clockMessage {
    if(overtime)return timerButton.accessibilityValue;
    NSString *detail=[NSString stringWithFormat:@"%@ · %@%@",focusState[0]==2?@"Break":@"Focus",focusState[2]?@"Paused · ":@"",timerButton.accessibilityValue];
    return focusState[4]?[detail stringByAppendingFormat:@" · Round %u",focusState[3]]:detail;
}
- (BOOL)focusSourceMatches:(uint32_t)key {
    if(!snapshotMode)return YES;
    NSString *current=PhysicalID(bookHandle,key);
    return current && focusSourceID && [current compare:focusSourceID options:NSLiteralSearch]==NSOrderedSame;
}
- (void)updateFocusTitle {
    NSString *name=[self focusSourceMatches:focusState[7]]?[self titleForKey:focusState[7]]:nil;
    focusSubject=scribble?@"Selected bullet":QuickAddPreview(name?:@"Removed bullet",72);
    if(!focusSubject.length)focusSubject=@"Untitled";
    UIButtonConfiguration *config=timerButton.configuration;
    config.title=[NSString stringWithFormat:@"%@   ·   %@",timerButton.largeContentTitle,focusSubject];
    timerButton.configuration=config;
    timerButton.accessibilityHint=focusSubject;
}
- (void)focusOptions { [self focusOn:focusState[7]]; }
- (void)focusOn:(uint32_t)requested {
    if (field.markedTextRange) return;
    [field resignFirstResponder]; [self storeRow]; [self tick:0];
    uint32_t phase=focusState[0], key=phase?focusState[7]:requested;
    if(!phase && snapshotMode)key=blood_ios_mirror_source(bookHandle,key)?:key;
    NSString *name=(!phase || [self focusSourceMatches:key])?[self titleForKey:key]:nil;
    if(!key||(!phase&&!name))return;
    NSString *target=scribble?@"Selected bullet":QuickAddPreview(name?:@"Removed bullet",72);
    if(!phase){
        FocusPicker *picker=[[FocusPicker alloc] initWithStyle:UITableViewStyleInsetGrouped];
        picker.subject=[@"Focus on: " stringByAppendingString:target];
        __weak Editor *owner=self;
        picker.start=^(BOOL pomodoro,NSArray<NSNumber *> *values,NSInteger sound){
            Editor *e=owner;if(!e||e->focusState[0]||![e titleForKey:key])return;
            e->focusState[7]=key;
            e->focusPlace=requested;
            e->focusPlaceID=e->snapshotMode?PhysicalID(e->bookHandle,requested):nil;
            e->focusMinutes=values[pomodoro?1:0].unsignedIntValue;
            for(int i=0;i<3;i++)e->focusState[8+i]=values[2+i].unsignedIntValue;
            [e tick:pomodoro?2:1];
            e->focusAudio.selection=sound;
        };
        UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:picker];
        [picker loadViewIfNeeded];
        __weak FocusPicker *timing=picker;
        UISheetPresentationControllerDetent *fit=[UISheetPresentationControllerDetent customDetentWithIdentifier:@"timing" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){
            return MIN(ctx.maximumDetentValue,timing.preferredHeight);
        }];
        nav.sheetPresentationController.detents=@[fit,UISheetPresentationControllerDetent.largeDetent];
        nav.sheetPresentationController.prefersGrabberVisible=YES;
        [self presentViewController:nav animated:YES completion:nil];return;
    }
    BOOL writable=name && !local.locked && !labCopy && (!snapshotMode || !(blood_ios_row_policy(bookHandle,key)&2));
    NSString *duration=focusState[5]<60?[NSString stringWithFormat:@"%u sec",focusState[5]]:[NSString stringWithFormat:@"%u min %u sec",focusState[5]/60,focusState[5]%60];
    NSString *detail=phase==4?[duration stringByAppendingString:writable?@" focused · What did you finish?":@" focused"]:phase==2?@"Break":phase==3?@"Ready for another round?":@"Focus session";
    if(phase==4 && !writable && reflection.length)detail=@"This bullet is unavailable. Copy your draft or keep it for later.";
    if(phase==4 && scribble)detail=@"Turn off Scribble to write or review your reflection.";
    if(phase<=2)detail=[self clockMessage];
    UIAlertController *panel=[UIAlertController alertControllerWithTitle:target message:detail preferredStyle:phase==4?UIAlertControllerStyleAlert:UIAlertControllerStyleActionSheet];
    clockPanel=phase<=2?panel:nil;
    if (phase==4 && !scribble && (writable||reflection.length)) {
        [panel addTextFieldWithConfigurationHandler:^(UITextField *input){input.placeholder=@"Add a reflection…";input.text=self->reflection;}];
        __weak UITextField *input=panel.textFields.firstObject;
        UIAlertAction *save=[UIAlertAction actionWithTitle:writable?@"Save reflection":@"Copy reflection" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            NSString *value=[input.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if(!writable){UIPasteboard.generalPasteboard.string=value;return;}
            if (!value.length || value.length>2048 || input.markedTextRange) return;
            NSData *data=[value dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            uint32_t child=0;
            self->local.savingSession=self->focusSessionID;
            if(self->snapshotMode){
                uint16_t label[4096];
                uint32_t n=blood_ios_reflection(self->focusDay,self->focusState[5],data.bytes,data.length/2,label,4096);
                if(n && !self->local.unsaved && [self focusSourceMatches:key]){
                    NSString *note=[[NSString alloc] initWithCharacters:label length:n];
                    child=[self appendText:note destination:key staged:YES];
                }
            }else child=[self commitAppend:^uint32_t(uint64_t h){
                uint32_t pos[4]={0};
                return blood_ios_edit(h,key,11,data.bytes,data.length/2,pos,4);
            }];
            self->local.savingSession=nil;
            if(!child){
                UIAlertController *failed=[UIAlertController alertControllerWithTitle:@"Reflection not added" message:self->local?@"Your draft is on this device. Open Reflect to try again.":@"Your draft is only in this window. Copy it before closing." preferredStyle:UIAlertControllerStyleAlert];
                [failed addAction:[UIAlertAction actionWithTitle:@"Copy text" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){UIPasteboard.generalPasteboard.string=self->reflection;}]];
                [failed addAction:[UIAlertAction actionWithTitle:@"Not now" style:UIAlertActionStyleCancel handler:nil]];
                [failed addAction:[UIAlertAction actionWithTitle:@"Review draft" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[self focusOptions];}]];
                failed.preferredAction=failed.actions.lastObject;
                [self presentViewController:failed animated:YES completion:nil];
                return;
            }
            [self tick:6];[self clearReceipt];
            if(self->snapshotMode){
                [self indexRows];[self rebuildRows];
                [self showReceipt:@"Reflection saved" key:@(child) action:Reflected];return;
            }
            uint32_t range[4];
            if(!blood_ios_scope(self->bookHandle,child,range,4))return;
            if(self->rootKey && (range[0]<self->scope[0] || range[0]>=self->scope[1]))[self openBranch:key query:nil here:NO];
            [self loadRow:child selection:NSMakeRange(value.length,0)];[self showActiveRow];
        }];
        [panel addAction:save];
        panel.preferredAction=save;
        [input addAction:[UIAction actionWithHandler:^(UIAction *action){
            if(input.markedTextRange){save.enabled=NO;return;}
            self->reflection=input.text.copy;[self storeFocus];
            NSUInteger length=[input.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length;
            save.enabled=length>0&&length<=2048;
        }] forControlEvents:UIControlEventEditingChanged];
        [input sendActionsForControlEvents:UIControlEventEditingChanged];
    }
    void (^add)(NSString *,uint32_t)=^(NSString *label,uint32_t op){
        [panel addAction:[UIAlertAction actionWithTitle:label style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[self tick:op];}]];
    };
    if (overtime) add(@"+5 min",7);
    if (phase<=2) {
        add(focusState[2]?@"Resume":@"Pause",3);
        if(focusState[2])panel.preferredAction=panel.actions.lastObject;
    }
    if (phase==1 && !overtime) {
        NSString *title=[@"Sound · " stringByAppendingString:FocusSounds()[focusAudio.selection]];
        [panel addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            FocusSoundPanel *sound=[[FocusSoundPanel alloc] initWithStyle:UITableViewStyleInsetGrouped];
            sound.audio=self->focusAudio;
            UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:sound];
            nav.sheetPresentationController.detents=@[UISheetPresentationControllerDetent.mediumDetent,UISheetPresentationControllerDetent.largeDetent];
            nav.sheetPresentationController.prefersGrabberVisible=YES;
            [self presentViewController:nav animated:YES completion:nil];
        }]];
    }
    if (phase==3) add([NSString stringWithFormat:@"Start round %u",focusState[3]+1],5);
    if (phase!=4 && name) [panel addAction:[UIAlertAction actionWithTitle:@"Back to focus" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        uint32_t place=key,position[4];
        if(self->snapshotMode && blood_ios_mirror_source(self->bookHandle,self->focusPlace)==key &&
           [PhysicalID(self->bookHandle,self->focusPlace) isEqual:self->focusPlaceID])place=self->focusPlace;
        if(!blood_ios_scope(self->bookHandle,place,position,4))return;
        if([self->visibleKeys containsObject:@(place)]){[self visitRow:place];[self showActiveRow];[self highlightRow];}
        else [self openBranch:position[3] query:nil here:NO source:place places:0 backlinks:NO];
    }]];
    if (phase==4) {
        if(reflection.length || panel.textFields.count){
            [panel addAction:[UIAlertAction actionWithTitle:@"Skip reflection" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
                if(!self->reflection.length){[self tick:6];return;}
                UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Discard reflection?" message:@"Your draft hasn’t been added to the outline." preferredStyle:UIAlertControllerStyleAlert];
                [ask addAction:[UIAlertAction actionWithTitle:@"Keep draft" style:UIAlertActionStyleCancel handler:nil]];
                [ask addAction:[UIAlertAction actionWithTitle:@"Discard" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *discard){[self tick:6];}]];
                [self presentViewController:ask animated:YES completion:nil];
            }]];
        }else add(@"Done",6);
    }else{
        uint32_t range[4],info[5]; uint16_t buf[16384];
        if(snapshotMode&&!labCopy&&!local.locked&&(blood_ios_row_policy(bookHandle,key)&10)==8 &&
           blood_ios_scope(bookHandle,key,range,4)&&blood_ios_row(bookHandle,range[0],true,buf,16384,info,5)&&!info[3]){
            [panel addAction:[UIAlertAction actionWithTitle:@"Complete task and end" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
                [self toggleRow:key operation:3];
            }]];
        }
        add(@"End session",writable?4:6);
    }
    [panel addAction:[UIAlertAction actionWithTitle:phase==4 && panel.textFields.count?@"Keep draft":phase==4?@"Not now":@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    panel.popoverPresentationController.sourceView=timerButton.hidden?moreButton:timerButton;
    [self presentViewController:panel animated:YES completion:nil];
}
- (void)presentDeck:(uint32_t)root {
    if(!bookHandle || (snapshotMode && !root) || scribble || anchorKey || emptyDay ||
       field.markedTextRange || local.locked || [self pendingDayText])return;
    [self storeRow];[field resignFirstResponder];
    if(local.unsaved){[self showReceipt:@"Save your changes before presenting." key:nil];return;}
    NSData *filter=outlineQuery?[self projectRows:0]:nil;
    NSMutableData *keys=[NSMutableData dataWithLength:10000*4];
    uint64_t plan=outlineQuery && !filter.length?0:blood_ios_deck(bookHandle,root,!hideCompleted,filter.bytes,filter.length/4,keys.mutableBytes,10000);
    if(!plan){[self showReceipt:@"Couldn’t present this view. Try a smaller branch." key:nil];return;}
    Presentation *page=[Presentation new];
    page.plan=plan;page.book=bookHandle;page.keys=keys;page.completed=completedRows;
    page.ordinals=snapshotMode?ordinals:nil;page.tagColors=tagColors;page.disabled=disabledPlugins;
    if(snapshotMode){
        __weak Editor *owner=self;
        page.sourceIcon=^UIImage *(uint32_t key,NSString **label){
            // A legacy origin can contain arbitrary text. Only present
            // canonical app names and the built-in capture labels.
            NSString *app=[owner creator:key part:3],*query=[owner creator:key part:1];
            if([@[@"from:shortcut",@"from:sandbar",@"from:voicenotes",@"from:dotflowy-cli"] containsObject:query])*label=[owner creator:key part:2];
            else if(app)*label=[@"Created by " stringByAppendingString:app];
            return *label?[owner creatorImage:key]:nil;
        };
    }
    const uint32_t *idx=rowIndex.bytes;
    NSMutableDictionary *slots=[NSMutableDictionary dictionary];
    for(NSUInteger i=0;i<rowIndex.length/16;i++)slots[@(idx[4*i])]=@(i);
    page.slots=slots;
    page.modalPresentationStyle=UIModalPresentationFullScreen;
    [self presentViewController:page animated:YES completion:nil];
}
- (NSString *)creator:(uint32_t)key part:(uint32_t)part {
    if(!snapshotMode || scribble || !key || local.locked)return nil;
    unichar buf[512];
    uint32_t n=blood_ios_creator(bookHandle,key,part,buf,512);
    return n?[[NSString alloc] initWithCharacters:buf length:n]:nil;
}
- (UIImage *)creatorImage:(uint32_t)key {
    NSString *query=[self creator:key part:1];
    static NSDictionary *images;
    static NSSet *external;
    static dispatch_once_t once;
    dispatch_once(&once,^{
        external=[NSSet setWithArray:@[@"from:shortcut",@"from:sandbar",@"from:voicenotes",@"from:dotflowy-cli"]];
        NSData *data=[NSData dataWithContentsOfURL:[NSBundle.mainBundle URLForResource:@"Creators" withExtension:@"json"]];
        NSDictionary *assets=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
        NSMutableDictionary *icons=[NSMutableDictionary dictionary];
        for(NSString *key in assets){
            NSData *png=[[NSData alloc] initWithBase64EncodedString:assets[key][@"image"] options:0];
            UIImage *icon=[UIImage imageWithData:png scale:3];
            if(icon)icons[key]=@[[icon imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate],assets[key][@"full"]];
        }
        images=icons;
    });
    BOOL generic=[NSUserDefaults.standardUserDefaults boolForKey:@"HideAIIcons"] && ![external containsObject:query];
    NSArray *asset=images[generic?@"generic":query?:@"fallback"]?:images[@"fallback"];
    UIColor *ink=[asset.lastObject boolValue]?UIColor.labelColor:DetailInk();
    UIImage *image=asset.firstObject?:[UIImage systemImageNamed:@"sparkles"];
    return [image imageWithTintColor:ink renderingMode:UIImageRenderingModeAlwaysOriginal];
}
- (UIButton *)creatorMark:(uint32_t)key {
    NSString *name=[self creator:key part:0];
    if(!name)return nil;
    NSString *query=[self creator:key part:1];
    UIButton *mark=[UIButton buttonWithType:UIButtonTypeSystem];
    [mark setImage:[self creatorImage:key] forState:UIControlStateNormal];
    mark.accessibilityLabel=[self creator:key part:2];
    mark.accessibilityIdentifier=@"creator";
    if(query){
        mark.accessibilityHint=[@"Find all notes from " stringByAppendingString:name];
        __weak Editor *owner=self;
        [mark addAction:[UIAction actionWithHandler:^(UIAction *a){[owner sourceInfo:key];}] forControlEvents:UIControlEventTouchUpInside];
    }else mark.enabled=NO;
    return mark;
}
- (void)sourceInfo:(uint32_t)key {
    if(scribble || field.markedTextRange)return;
    if(snapshotMode){
        NSString *query=[self creator:key part:1];
        if(query)[self find:query here:NO];
        return;
    }
    uint32_t source=blood_ios_origin(key);
    NSString *label=@[@"Local note",@"Created by Amp",@"Captured from YouTube",@"Captured from Spotify"][source];
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:label message:@"Sample origin · Editing the text does not change its source." preferredStyle:UIAlertControllerStyleAlert];
    if (source>=2) {
        NSURL *url=[NSURL URLWithString:source==2?@"https://www.youtube.com/watch?v=jNQXAC9IVRw":@"https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"];
        [alert addAction:[UIAlertAction actionWithTitle:@"Open original" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil];}]];
    }
    [alert addAction:[UIAlertAction actionWithTitle:@"Close" style:UIAlertActionStyleCancel handler:nil]];
    [self presentViewController:alert animated:YES completion:nil];
}
- (void)readLitany:(NSData *)binding {
    const uint32_t *ids=binding.bytes;
    NSMutableDictionary *source=[NSMutableDictionary dictionary];
    NSMutableData *buf=[NSMutableData dataWithLength:maxUnits*2];
    const uint32_t *idx=rowIndex.bytes;
    for(uint32_t i=0;i<rowIndex.length/16;i++){
        if(idx[i*4]!=ids[0])continue;
        for(uint32_t j=i+1;j<idx[i*4+3];j++){
            uint32_t info[5],key=blood_ios_row(bookHandle,j,false,buf.mutableBytes,maxUnits,info,5);
            if(!key)return;
            source[@(key)]=[[NSString alloc] initWithCharacters:buf.bytes length:info[0]];
        }
        break;
    }
    __block NSString *answer=source[@(ids[2])];
    if(!answer)return;
    UIViewController *page=[UIViewController new]; page.title=@"Litany";
    page.view.backgroundColor=UIColor.systemBackgroundColor;
    __weak UIViewController *weakPage=page;
    __weak Editor *owner=self;
    page.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose primaryAction:[UIAction actionWithHandler:^(UIAction *a){[weakPage dismissViewControllerAnimated:YES completion:nil];}]];
    UIScrollView *scroll=[[UIScrollView alloc] initWithFrame:page.view.bounds];
    scroll.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    [page.view addSubview:scroll];
    UIStackView *stack=[UIStackView new]; stack.axis=UILayoutConstraintAxisVertical; stack.spacing=12; stack.translatesAutoresizingMaskIntoConstraints=NO;
    [scroll addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[[stack.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor constant:24],[stack.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor constant:-32],[stack.leadingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.leadingAnchor constant:24],[stack.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor constant:-48]]];
    __weak UIStackView *weakStack=stack;
    for(NSUInteger i=3;i<binding.length/4;i++){
        UILabel *request=[UILabel new]; request.numberOfLines=0; request.font=[UIFont preferredFontForTextStyle:UIFontTextStyleTitle2]; request.text=source[@(ids[i])];
        [stack addArrangedSubview:request];
        UIButton *response=SheetAction(answer,nil,NO,^{
            UIViewController *form=[UIViewController new]; form.title=@"Shared response"; form.view.backgroundColor=UIColor.systemBackgroundColor;
            UITextView *input=[UITextView new]; input.accessibilityLabel=@"Response"; input.font=[UIFont preferredFontForTextStyle:UIFontTextStyleTitle3]; input.text=answer;
            input.smartQuotesType=UITextSmartQuotesTypeNo; input.translatesAutoresizingMaskIntoConstraints=NO; [form.view addSubview:input];
            UILayoutGuide *safe=form.view.safeAreaLayoutGuide;
            [NSLayoutConstraint activateConstraints:@[[input.topAnchor constraintEqualToAnchor:safe.topAnchor constant:12],[input.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:20],[input.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-20],[input.bottomAnchor constraintEqualToAnchor:form.view.keyboardLayoutGuide.topAnchor]]];
            __weak UIViewController *weakForm=form;
            form.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemSave primaryAction:[UIAction actionWithHandler:^(UIAction *a){
                Editor *e=owner; if(!e||input.markedTextRange)return;
                if(![answer isEqual:input.text]){
                    NSData *old=[answer dataUsingEncoding:NSUTF16LittleEndianStringEncoding],*updated=[input.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
                    uint16_t blank=0;
                    if(!blood_ios_respond(e->bookHandle,binding.bytes,binding.length/4,old.bytes?:&blank,old.length/2,updated.bytes?:&blank,updated.length/2)){
                        weakForm.navigationItem.prompt=@"Couldn’t apply this edit. Check the source."; return;
                    }
                    answer=input.text.copy; [e saveOutline]; [e loadRow:e->activeRow selection:NSMakeRange(0,0)];
                    for(UIView *item in weakStack.arrangedSubviews)if([item isKindOfClass:UIButton.class]){
                        UIButton *button=(UIButton *)item; UIButtonConfiguration *config=button.configuration;
                        config.title=answer; button.configuration=config; button.accessibilityLabel=answer;
                    }
                    if([e->local.status hasPrefix:@"Not saved"])weakPage.navigationItem.prompt=e->local.status;
                }
                [weakPage.navigationController popViewControllerAnimated:YES];
            }]];
            [weakPage.navigationController pushViewController:form animated:YES]; [input becomeFirstResponder]; [input selectAll:nil];
        });
        for(NSLayoutConstraint *constraint in response.constraints)if(constraint.firstAttribute==NSLayoutAttributeHeight)constraint.active=NO;
        [response.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
        response.titleLabel.numberOfLines=0; response.accessibilityHint=@"Edit the response for every request";
        [stack addArrangedSubview:response]; [stack setCustomSpacing:32 afterView:response];
    }
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:page];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)refreshCalendarGrouping {
    weekOffset=0;
    [heights removeAllObjects];
    uint32_t info[4];
    if(!activeRow || emptyDay){[self indexRows];[self refresh];[self rebuildRows];return;}
    uint32_t target=activeRow;
    if(!blood_ios_scope(bookHandle,target,info,4)){
        [self indexRows];target=visibleKeys.firstObject.unsignedIntValue;
    }
    [self loadRow:target selection:field.selectedRange];
}
- (void)confirmWeek {
    if(!weekNotice)return;
    weekNotice=NO;
    if(local.unsaved || !(blood_ios_week_history(bookHandle)&1))return;
    [self showReceipt:blood_ios_week_start(bookHandle)?@"Weeks start on Monday":@"Weeks start on Sunday" key:nil action:Regrouped];
}
- (UISegmentedControl *)weekChoice:(UICalendarView *)calendar {
    if(!local || labCopy || local.locked)return nil;
    UISegmentedControl *days=[[UISegmentedControl alloc] initWithItems:@[@"Sunday",@"Monday"]];
    [days setTitleTextAttributes:@{NSFontAttributeName:[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:15] maximumPointSize:20]} forState:UIControlStateNormal];
    [days.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    days.selectedSegmentIndex=blood_ios_week_start(bookHandle);
    days.accessibilityLabel=@"Week starts on";days.accessibilityHint=WeekHelp;
    __weak UICalendarView *grid=calendar;
    __weak Editor *owner=self;
    [days addAction:[UIAction actionWithHandler:^(UIAction *action){
        Editor *e=owner;if(!e)return;
        UISegmentedControl *weekControl=action.sender;
        NSString *problem=[e regroupWeek:(uint32_t)weekControl.selectedSegmentIndex];
        weekControl.selectedSegmentIndex=blood_ios_week_start(e->bookHandle);
        UICalendarView *picker=grid;
        if(picker){
            // Replacing the calendar clears UIKit’s selected day. Keep both
            // the selection and the month being browsed, which may differ.
            UICalendarSelectionSingleDate *selection=(id)picker.selectionBehavior;
            NSDateComponents *selected=selection.selectedDate,*visible=picker.visibleDateComponents;
            NSCalendar *cal=picker.calendar.copy;cal.firstWeekday=weekControl.selectedSegmentIndex+1;
            picker.calendar=cal;
            [selection setSelectedDate:selected animated:NO];
            [picker setVisibleDateComponents:visible animated:NO];
        }
        if(!problem)return;
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:@"Daily notes" message:problem preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
        [e.presentedViewController presentViewController:alert animated:YES completion:nil];
    }] forControlEvents:UIControlEventValueChanged];
    return days;
}
- (NSString *)regroupWeek:(uint32_t)target {
    if(field.markedTextRange || anchorKey || local.locked)return @"Finish editing before changing the week.";
    [self storeRow];
    if([self pendingDayText] || local.unsaved)return @"Save your changes before switching weeks.";
    uint32_t count=blood_ios_week_start_needed(bookHandle,target);
    if(count==UINT32_MAX)return @"Check for renamed headings, moved days, locks or mirrors. Your weeks haven’t changed.";
    NSMutableData *ids=[NSMutableData dataWithCapacity:36*count];
    for(uint32_t i=0;i<count;i++)[ids appendData:[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSASCIIStringEncoding]];
    uint8_t dummy=0;
    uint32_t result=blood_ios_set_week_start(bookHandle,target,ids.bytes?:&dummy,ids.length,(uint64_t)(NSDate.date.timeIntervalSince1970*1000));
    if(!result)return @"Couldn’t regroup your calendar. Your weeks haven’t changed.";
    if(result==1){
        redoDay=0;weekNotice=YES;
        [self saveOutline];[self forgetRemovedRows];[self refreshCalendarGrouping];
        if(local.unsaved)return @"This change isn’t saved. Close this sheet and tap Not saved to retry.";
    }
    return nil;
}
- (void)pluginSettings {
    PluginSettings *page=[[PluginSettings alloc] initWithStyle:UITableViewStyleInsetGrouped];
    page.disabled=disabledPlugins;page.focusing=focusState[0]!=0;
    page.hasReflection=reflection.length!=0;
    page.emptyDate=emptyDay!=0;
    page.hasEntry=[self pendingDayText] || (emptyDay && (local.locked || field.markedTextRange));
    __weak Editor *owner=self;
    page.week=[self weekChoice:nil];
    page.savedTiming=^{
        Editor *e=owner;if(e && e->focusState[0])UpdateFocusAlerts(e->local.name?:@"preview",e->focusState,e->focusMinutes);
    };
    page.closed=^{[owner confirmWeek];};
    page.changed=^(uint32_t disabled){
        Editor *e=owner;if(!e)return;
        e->disabledPlugins=disabled;
        [NSUserDefaults.standardUserDefaults setInteger:disabled forKey:@"DisabledPlugins"];
        if ((disabled&FocusOff) && e->focusState[0]) [e tick:6];
        // An unwritten day has no outline page when Daily is off.
        if((disabled&DailyOff) && e->emptyDay)[e openBranch:0 query:nil here:NO];
        [e->heights removeAllObjects];[e updatePath];[e refresh];[e rebuildRows];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:page];
    nav.presentationController.delegate=self;
    CGFloat calendarHeight=page.week?74:0;
    UISheetPresentationControllerDetent *fit=[UISheetPresentationControllerDetent customDetentWithIdentifier:@"plugins" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){
        CGFloat line=[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight;
        return MIN(ctx.maximumDetentValue,232+17*line+calendarHeight);
    }];
    nav.sheetPresentationController.detents=@[fit,UISheetPresentationControllerDetent.largeDetent];
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    [self presentViewController:nav animated:YES completion:nil];
}
- (uint32_t)linkedKey:(NSString *)token {
    if (!bookHandle) return [token isEqualToString:@"n_ab_12"] ? 2 : 0;
    NSData *key=[token dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    return blood_ios_resolve(bookHandle,key.bytes,key.length/2);
}
- (NSString *)referenceForKey:(uint32_t)key {
    if(local.locked || field.markedTextRange)return nil;
    uint16_t token[16380];
    uint32_t length=blood_ios_reference(bookHandle,key,0,token,16380);
    if(snapshotMode && !length)return nil;
    if(!length){
        uint64_t seed;arc4random_buf(&seed,sizeof seed);
        length=blood_ios_reference(bookHandle,key,seed,token,32);
        if(!length){UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Couldn’t create link");return nil;}
        [self saveOutline];
    }
    if(local.unsaved){[self openRecovery];return nil;}
    return [[NSString alloc] initWithCharacters:token length:length];
}
- (UIAction *)copyNoteLink:(uint32_t)key {
    if(!key || !local || local.locked || labCopy)return nil;
    if(snapshotMode){
        uint16_t token[16380];
        if(!blood_ios_reference(bookHandle,key,0,token,16380))return nil;
    }
    __weak Editor *owner=self;
    return [UIAction actionWithTitle:@"Copy note link" image:[UIImage systemImageNamed:@"link"] identifier:nil handler:^(UIAction *action){
        Editor *e=owner;
        if (!e || !e->local || e->local.locked || e->field.markedTextRange) return;
        NSString *bare=[e referenceForKey:key];
        if(!bare)return;
        UIPasteboard.generalPasteboard.string=[NSString stringWithFormat:@"[[%@]]",bare];
        [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeSuccess];
        [e showReceipt:@"Note link copied · Paste in this outline" key:nil action:CopiedLink];
    }];
}
- (void)readingSizeChanged {
    // Invalidate heights even at the same viewport width. rebuildRows anchors
    // the reading position, or reveals the active caret after rewrapping.
    uint64_t openCommands=mask;
    NSInteger selectedCommand=choice;
    BOOL selectedInView=NO;
    if(selectedBranches)for(UIView *line in lines)if(line.tag==anchorKey && [line.accessibilityIdentifier isEqual:@"outline-selection"] && CGRectIntersectsRect(line.frame,paper.bounds)){selectedInView=YES;break;}
    measuredWidth=0; weekStrip.tag=0;
    if(selectedBranches)[self updateSelectionActions];
    if(selectedBranches||receipt)[self updateStatus];
    if(!field.text.length && !field.markedTextRange)field.font=ReadingFont();
    [self updatePath];[self refresh];[self.view setNeedsLayout];
    if(openCommands && field.isFirstResponder && !field.markedTextRange && !field.selectedRange.length && NSMaxRange(suggestionRange)==field.selectedRange.location){
        [self.view layoutIfNeeded];
        [self showCommands:openCommands];
        choice=MIN(selectedCommand,(NSInteger)matches.count-1);
        [self navigate:nil];
    }
    // The final dock height and newly visible wrapped rows can shift the
    // selected block a second time. Don't pull a scrolled-away pick back.
    if(selectedInView){
        NSData *keys=selectedBranches;
        dispatch_async(dispatch_get_main_queue(),^{
            if(self->selectedBranches!=keys || self->paper.dragging)return;
            [self.view layoutIfNeeded];[self revealSelectedRows];
        });
    }
}
- (NSArray<UIMenu *> *)appearanceMenus {
    __weak Editor *owner=self;
    NSMutableArray *modes=[NSMutableArray array];
    for(NSInteger style=0;style<=2;style++){
        UIAction *pick=[UIAction actionWithTitle:@[@"System",@"Light",@"Dark"][style] image:[UIImage systemImageNamed:@[@"circle.lefthalf.filled",@"sun.max",@"moon"][style]] identifier:nil handler:^(UIAction *a){
            [NSUserDefaults.standardUserDefaults setInteger:style forKey:@"Appearance"];
            owner.view.window.overrideUserInterfaceStyle=style;
        }];
        pick.state=self.view.window.overrideUserInterfaceStyle==style?UIMenuElementStateOn:UIMenuElementStateOff;
        [modes addObject:pick];
    }
    NSMutableArray *sizes=[NSMutableArray array];
    NSInteger current=[NSUserDefaults.standardUserDefaults integerForKey:@"ReadingSize"];
    if(current!=15 && current!=19)current=17;
    for(NSInteger size=15;size<=19;size+=2){
        NSString *label=@[@"Small",@"Default",@"Large"][(size-15)/2];
        UIAction *pick=[UIAction actionWithTitle:label image:nil identifier:nil handler:^(UIAction *a){
            [NSUserDefaults.standardUserDefaults setInteger:size forKey:@"ReadingSize"];
            [owner readingSizeChanged];
        }];
        pick.state=current==size?UIMenuElementStateOn:UIMenuElementStateOff;
        [sizes addObject:pick];
    }
    return @[[UIMenu menuWithTitle:@"Appearance" image:[UIImage systemImageNamed:@"circle.lefthalf.filled"] identifier:nil options:UIMenuOptionsSingleSelection children:modes],
             [UIMenu menuWithTitle:@"Text size" image:[UIImage systemImageNamed:@"textformat.size"] identifier:nil options:UIMenuOptionsSingleSelection children:sizes]];
}
- (void)chooseAppearance {
    UIAlertController *panel=[UIAlertController alertControllerWithTitle:@"Appearance" message:nil preferredStyle:UIAlertControllerStyleActionSheet];
    for(UIMenu *menu in [self appearanceMenus])for(UIAction *option in menu.children){
        NSString *title=option.title;
        if([menu.title isEqual:@"Text size"])title=[@"Text size: " stringByAppendingString:title];
        if(option.state==UIMenuElementStateOn)title=[title stringByAppendingString:@" ✓"];
        [panel addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[self->moreButton sendAction:option];}]];
    }
    [panel addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    panel.popoverPresentationController.sourceView=moreButton;
    [self presentViewController:panel animated:YES completion:nil];
}
- (UIMenu *)deviceMenu {
    __weak Editor *owner=self;
    NSMutableArray *settings=[NSMutableArray arrayWithObject:[UIAction actionWithTitle:@"Plugins" image:[UIImage systemImageNamed:@"puzzlepiece.extension"] identifier:nil handler:^(UIAction *a){[owner pluginSettings];}]];
    [settings addObjectsFromArray:[self appearanceMenus]];
    UIAction *guides=[UIAction actionWithTitle:@"Show indent guides" image:[UIImage systemImageNamed:@"list.bullet.indent"] identifier:nil handler:^(UIAction *a){
        [NSUserDefaults.standardUserDefaults setBool:a.state==UIMenuElementStateOn forKey:@"HideIndentGuides"];
        [owner rebuildRows];
    }];
    guides.state=[NSUserDefaults.standardUserDefaults boolForKey:@"HideIndentGuides"]?UIMenuElementStateOff:UIMenuElementStateOn;
    [settings addObject:guides];
    if(snapshotMode){
        UIAction *icons=[UIAction actionWithTitle:@"Show AI app icons" image:[UIImage systemImageNamed:@"sparkles"] identifier:nil handler:^(UIAction *a){
            [NSUserDefaults.standardUserDefaults setBool:a.state==UIMenuElementStateOn forKey:@"HideAIIcons"];
            [owner rebuildRows];
        }];
        icons.state=[NSUserDefaults.standardUserDefaults boolForKey:@"HideAIIcons"]?UIMenuElementStateOff:UIMenuElementStateOn;
        [settings addObject:icons];
    }
    if(snapshotMode && !labCopy){
        [settings addObject:[UIAction actionWithTitle:@"Trash…" image:[UIImage systemImageNamed:@"trash"] identifier:nil handler:^(UIAction *a){[owner reviewTrash];}]];
    }
    if(local)[settings addObject:[UIAction actionWithTitle:@"Recovery Center" image:[UIImage systemImageNamed:@"clock.arrow.circlepath"] identifier:nil handler:^(UIAction *a){[owner openRecovery];}]];
    return [UIMenu menuWithTitle:@"On this device" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:settings];
}
- (UIAction *)lockAction:(uint32_t)key page:(BOOL)page {
    if(!key || !local || !snapshotMode || labCopy || local.locked || local.unsaved || anchorKey || [self pendingDayText])return nil;
    uint32_t action=blood_ios_lock_action(bookHandle,key);
    if(!action)return nil;
    BOOL protect=action==1;
    NSString *verb=protect?@"Lock":@"Unlock";
    NSString *label=[verb stringByAppendingString:page?@" this page…":@" branch…"];
    sqlite3_int64 revision=local.revision;
    __weak Editor *owner=self;
    return [UIAction actionWithTitle:label image:[UIImage systemImageNamed:protect?@"lock":@"lock.open"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;
        if(!e || e->local.revision!=revision)return;
        [e confirmLock:key protect:protect];
    }];
}
- (void)confirmLock:(uint32_t)key protect:(BOOL)protect {
        if(field.markedTextRange || self.presentedViewController || local.locked || local.unsaved || labCopy || [self pendingDayText])return;
        [field resignFirstResponder];[self storeRow];
        if(local.unsaved || blood_ios_lock_action(bookHandle,key)!=(protect?1:2))return;
        sqlite3_int64 revision=local.revision;
        __weak Editor *owner=self;
        NSString *verb=protect?@"Lock":@"Unlock";
        NSString *name=scribble?@"Hidden note":QuickAddPreview([self titleForKey:key],52);
        NSString *title=[NSString stringWithFormat:@"%@ “%@”?",verb,name.length?name:@"Untitled"];
        NSString *detail=protect?@"This branch becomes read-only, including hidden bullets.":@"This removes the lock from the original and all its mirrors in this copy. Children with their own locks stay protected.";
        uint32_t outside=protect?blood_ios_lock_reach(bookHandle,key):0;
        if(outside)detail=[detail stringByAppendingFormat:@" Mirrors also make %u %@ outside this branch read-only in this copy.",outside,outside==1?@"bullet":@"bullets"];
        UIAlertController *ask=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
        [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        [ask addAction:[UIAlertAction actionWithTitle:verb style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            Editor *editor=owner;if(!editor || editor->field.markedTextRange)return;
            [editor storeRow];
            if(editor->local.locked || editor->local.unsaved || editor->local.revision!=revision ||
               (editor->activeRow && ![editor->storedText isEqual:editor->field.text]) || !blood_ios_set_locked(editor->bookHandle,key,protect)){
                [editor showReceipt:@"Couldn’t change the lock. Reopen the menu." key:nil];return;
            }
            [editor clearReceipt];[editor saveOutline];
            // A lock can reach the current editor through a different branch.
            // Recompute editability without navigating away from this occurrence.
            [editor->heights removeAllObjects];
            [editor loadRow:editor->activeRow selection:editor->field.selectedRange];
            if(!editor->local.unsaved)[editor showReceipt:protect?@"Branch locked":@"Lock removed" key:nil action:protect?Protected:Unprotected];
        }]];
        [self presentViewController:ask animated:YES completion:nil];
}
- (void)setSpotlight:(BOOL)enabled {
    spotlight=enabled;
    [NSUserDefaults.standardUserDefaults setBool:enabled forKey:@"Spotlight"];
    [self updatePath];
    [self rebuildRows];
    [self alignSpotlight];
}
- (NSArray *)outlineActions:(uint32_t)contextKey {
    if (field.markedTextRange) return @[];
    BOOL editing=field.isFirstResponder;
    [field resignFirstResponder];
    [self storeRow];
    NSMutableArray *items = [NSMutableArray array];
    NSMutableArray *groups=[NSMutableArray array];
    __weak Editor *owner = self;
    if(!contextKey && !labCopy && labCapture.hidden && !local.locked)[groups addObject:[UIAction actionWithTitle:@"Quick add" image:[UIImage systemImageNamed:@"square.and.pencil"] identifier:nil handler:^(UIAction *a){[owner capture];}]];
    uint32_t selected = contextKey?:activeRow;
    uint32_t calendar=blood_ios_day_key(bookHandle,selected);
    BOOL group=calendar && (calendar<10000000 || calendar>=100000000);
    NSData *taskText=[field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint32_t marker=!snapshotMode&&taskText.length?blood_ios_task_prefix(taskText.bytes,taskText.length/2):0;
    uint32_t policy=snapshotMode?blood_ios_row_policy(bookHandle,selected):0;
    BOOL branch = NO, folded = NO, done = NO, indent = NO, outdent = NO;
    const uint32_t *idx=rowIndex.bytes;
    for (uint32_t i=scope[0];i<scope[1];i++) if(idx[4*i]==selected){
        uint32_t data[5]; uint16_t buf[16384];
        if(!blood_ios_row(bookHandle,i,true,buf,16384,data,5))break;
        branch = selected!=rootKey && data[4]>i+1; folded = data[2]; done = data[3];
        indent = i>scope[0] && idx[4*i-3]>=data[1]; outdent = data[1]>scope[2]+(rootKey?1:0);
        break;
    }
    uint32_t history=[self availableHistory];
    if(history&1)[items addObject:[UIAction actionWithTitle:@"Undo" image:[UIImage systemImageNamed:@"arrow.uturn.backward"] identifier:nil handler:^(UIAction *a){[owner clearReceipt];[owner change:9];[owner showActiveRow];}]];
    if(history&2)[items addObject:[UIAction actionWithTitle:@"Redo" image:[UIImage systemImageNamed:@"arrow.uturn.forward"] identifier:nil handler:^(UIAction *a){[owner change:10];[owner showActiveRow];}]];
    if(!contextKey && !anchorKey && !emptyDay && ![self pendingDayText]){
        UIAction *show=[UIAction actionWithTitle:@"Show completed" image:[UIImage systemImageNamed:@"checkmark.circle"] identifier:nil handler:^(UIAction *a){[owner toggleCompletedVisibility];}];
        if(hiddenMatches)show.subtitle=[NSString stringWithFormat:@"Show %u hidden %@",hiddenMatches,hiddenMatches==1?@"match":@"matches"];
        show.state=hideCompleted?UIMenuElementStateOff:UIMenuElementStateOn;
        [items addObject:show];
    }
    if(!contextKey && !anchorKey && ![self pendingDayText]){
        UIAction *light=[UIAction actionWithTitle:@"Spotlight mode" image:[UIImage systemImageNamed:@"viewfinder"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e)return;
            [e setSpotlight:!e->spotlight];
            if(editing && e->activeRow==selected && e->field.editable)[e->field becomeFirstResponder];
        }];
        light.state=spotlight?UIMenuElementStateOn:UIMenuElementStateOff;
        [items addObject:light];
    }
    if(rootKey)[items addObject:[self starAction:rootKey]];
    UIAction *pageLink=[self copyNoteLink:rootKey];
    if(pageLink)[items addObject:pageLink];
    BOOL canCopy=local && !labCopy && !scribble && !anchorKey && !emptyDay && ![self pendingDayText];
    if(canCopy){
        UIAction *copy=[UIAction actionWithTitle:@"Copy as Markdown" image:[UIImage systemImageNamed:@"doc.on.doc"] identifier:nil handler:^(UIAction *action){[owner copyMarkdown];}];
        copy.subtitle=rootKey?@"This page, including hidden bullets":@"Entire outline, including hidden bullets";
        [items addObject:copy];
    }
    if(items.count)[groups addObject:[UIMenu menuWithTitle:@"This view" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:items]];
    items=[NSMutableArray array];
    if(local && !contextKey && !labCopy && !local.locked && !anchorKey && !emptyDay && ![self pendingDayText] && !outlineQuery){
        uint32_t page=rootKey;
        UIAction *collapse=[UIAction actionWithTitle:@"Collapse all" image:[UIImage systemImageNamed:@"arrow.down.right.and.arrow.up.left"] identifier:nil handler:^(UIAction *a){[owner foldPage:page collapsed:YES];}];
        UIAction *expand=[UIAction actionWithTitle:@"Expand all" image:[UIImage systemImageNamed:@"arrow.up.left.and.arrow.down.right"] identifier:nil handler:^(UIAction *a){[owner foldPage:page collapsed:NO];}];
        UIMenu *visibility=[UIMenu menuWithTitle:@"" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:@[collapse,expand]];
        if(!UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))visibility.preferredElementSize=UIMenuElementSizeMedium;
        [groups addObject:visibility];
    }
    if(rootKey && snapshotMode && !labCopy && !local.locked){
        uint32_t page=rootKey;
        UIAction *lock=[self lockAction:page page:YES];
        if(lock)[items addObject:lock];
        [items addObject:[UIAction actionWithTitle:@"Mirror page to…" image:[UIImage systemImageNamed:@"square.on.square"] identifier:nil handler:^(UIAction *a){[owner pickDestinationForMirror:page];}]];
    }
    if(!labCopy && !(disabledPlugins&DailyOff))[items addObject:[UIAction actionWithTitle:@"Today" image:[UIImage systemImageNamed:@"calendar"] identifier:nil handler:^(UIAction *a){[owner calendarShortcut];}]];
    BOOL canFocus=!(disabledPlugins&FocusOff)&&!focusState[0];
    uint32_t pageKey=rootKey;
    if(!editing && snapshotMode && pageKey && !labCopy && !local.locked && blood_ios_can_insert(bookHandle,pageKey,3)){
        [items addObject:[UIAction actionWithTitle:@"Add child" image:[UIImage systemImageNamed:@"plus"] identifier:nil handler:^(UIAction *a){[owner insertAt:pageKey place:3];}]];
    }
    if(canFocus&&pageKey)[items addObject:[UIAction actionWithTitle:@"Focus on this page…" image:[UIImage systemImageNamed:@"timer"] identifier:nil handler:^(UIAction *a){[owner focusOn:pageKey];}]];
    BOOL canPresent=bookHandle && !emptyDay && !scribble && !anchorKey && !local.locked && !local.unsaved && ![self pendingDayText];
    if(canPresent && (pageKey || !snapshotMode)){
        UIAction *present=[UIAction actionWithTitle:@"Present this page" image:[UIImage systemImageNamed:@"play.rectangle"] identifier:nil handler:^(UIAction *a){[owner presentDeck:pageKey];}];
        present.subtitle=@"Includes folded branches";[items addObject:present];
    }
    UIAction *script=[UIAction actionWithTitle:@"Scribble" image:[UIImage systemImageNamed:@"pencil.and.scribble"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(!e)return;
        e->scribble=!e->scribble; [NSUserDefaults.standardUserDefaults setBool:e->scribble forKey:@"Scribble"];
        [e updatePath];[e rebuildRows];[e refresh];
    }];
    script.state=scribble?UIMenuElementStateOn:UIMenuElementStateOff; [items addObject:script];
    if(!selected){
        if(![self pendingDayText]){
            if(local)[items addObject:[self transferMenu]];
            [items addObject:[self deviceMenu]];
        }
        [groups addObjectsFromArray:items];
        return groups;
    }
    NSMutableArray *actions = [NSMutableArray array];
    UIMenu *display=nil;
    if(snapshotMode && !labCopy && !scribble && !(disabledPlugins&EmbedsOff) && !anchorKey && !group && !emptyDay){
        uint32_t range[4],info[5],pos[4]={0}; uint16_t source[16384];
        if(blood_ios_scope(bookHandle,selected,range,4) && blood_ios_row(bookHandle,range[0],false,source,16384,info,5)==selected){
            NSData *data=[NSData dataWithBytes:source length:info[0]*2];
            NSURL *url=PlayerAddress(data);
            uint32_t mode=url && !local.locked && !local.unsaved && !(policy&2) && (!activeMirror || contextKey)?blood_ios_display(bookHandle,selected,source,info[0],0,pos,4):0;
            if(mode){
                NSMutableArray *choices=[NSMutableArray array];
                BOOL customTitle=pos[2]!=0;
                sqlite3_int64 revision=local.revision;
                for(uint32_t target=1;target<=3;target++){
                    UIAction *option=[UIAction actionWithTitle:@[@"Plain URL",@"Link title",@"Embed"][target-1] image:[UIImage systemImageNamed:@[@"textformat",@"link",@"play.rectangle"][target-1]] identifier:nil handler:^(UIAction *a){
                        Editor *e=owner;
                        if(!e || target==mode || e->field.markedTextRange || e->local.locked || e->local.unsaved || e->local.revision!=revision || e->scribble || (e->disabledPlugins&EmbedsOff))return;
                        if(contextKey)[e visitRow:selected];
                        if(e->activeRow!=selected || e->activeMirror || ![e->field.text isEqual:e->storedText])return;
                        NSRange r=e->field.selectedRange;
                        uint32_t p[4]={r.location,NSMaxRange(r),0,0};
                        if(!blood_ios_display(e->bookHandle,selected,data.bytes,data.length/2,target,p,4)){
                            [e showReceipt:@"Couldn’t change how this link appears" key:nil];return;
                        }
                        [e clearReceipt];[e saveOutline];
                        [e loadRow:selected selection:NSMakeRange(p[2],p[3]-p[2])];[e showActiveRow];
                        if(customTitle && !e->local.unsaved)[e showReceipt:@"Link title replaced" key:nil action:StyleChanged];
                        if(editing && !contextKey && target!=3){[e->field becomeFirstResponder];[e revealCaret];}
                    }];
                    option.state=target==mode?UIMenuElementStateOn:UIMenuElementStateOff;
                    if(customTitle && target!=2)option.subtitle=@"Replaces custom title";
                    else if(target==3)option.subtitle=@"Asks before loading";
                    [choices addObject:option];
                }
                display=[UIMenu menuWithTitle:@"Display as" image:[UIImage systemImageNamed:@"rectangle.on.rectangle"] identifier:nil options:UIMenuOptionsSingleSelection children:choices];
                if(blood_ios_occurrences(bookHandle,selected)>1)display.subtitle=@"Changes all mirrors";
            }
        }
    }
    if(playerURL && !contextKey && !scribble)[items addObject:[UIAction actionWithTitle:@"Media options" image:[UIImage systemImageNamed:@"play.rectangle"] identifier:nil handler:^(UIAction *a){[owner offerPlayer];}]];
    if(marker)done=(marker&256)!=0;
    if(local && !labCopy && !local.locked && !(policy&2) && !group){
        NSRange insertion=field.selectedRange;
        [actions addObject:[UIAction actionWithTitle:@"Attach file…" image:[UIImage systemImageNamed:@"paperclip"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->field.markedTextRange)return;
            if(contextKey)[e visitRow:selected];
            if(e->activeRow==selected && e->field.editable)[e chooseAttachmentReplacing:NSMakeRange(0,0)];
        }]];
        [actions addObject:[UIAction actionWithTitle:@"Link to note…" image:[UIImage systemImageNamed:@"link.badge.plus"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;
            if(!e || e->field.markedTextRange || e->local.unsaved)return;
            if(contextKey)[e visitRow:selected];
            if(e->activeRow!=selected || !e->field.editable)return;
            NSString *source=e->field.text.copy;
            NSRange range=contextKey?NSMakeRange(source.length,0):insertion;
            OutlineFind *picker=[e finder];picker.linkingFrom=selected;
            picker.open=^(uint64_t target,NSString *q,BOOL scoped){
                Editor *editor=owner;
                if(editor && editor->activeRow==selected && [source isEqual:editor->field.text])
                    [editor insertReference:(uint32_t)target date:NO range:range];
            };
            [e presentViewController:[[UINavigationController alloc] initWithRootViewController:picker] animated:YES completion:nil];
        }]];
    }
    BOOL projected=activeMirror && !contextKey;
    if((contextKey || editing) && selected!=rootKey){
        UIAction *lock=[self lockAction:selected page:NO];
        if(lock)[actions insertObject:lock atIndex:0];
    }
    if(projected || (policy&4))[actions addObject:[UIAction actionWithTitle:projected?@"Open this bullet in source":@"Open source" image:[UIImage systemImageNamed:@"arrow.up.right"] identifier:nil handler:^(UIAction *a){[owner openBranch:selected query:nil here:NO];}]];
    if(snapshotMode&&!labCopy&&!local.locked&&!projected){
        for(uint32_t place=2;place<=3;place++){
            if((selected==rootKey&&place==2)||!blood_ios_can_insert(bookHandle,selected,place))continue;
            [actions addObject:[UIAction actionWithTitle:place==2?@"Add below":@"Add child" image:[UIImage systemImageNamed:place==2?@"plus":@"arrow.turn.down.right"] identifier:nil handler:^(UIAction *a){[owner insertAt:selected place:place];}]];
        }
        uint32_t current=blood_ios_kind(bookHandle,selected);
        if(!(policy&2) && current && current<=4){
            NSArray *titles=@[@"Bullet",@"To-do",@"Paragraph",@"Numbered list"];
            NSArray *icons=@[@"list.bullet",@"checkmark.square",@"text.alignleft",@"list.number"];
            NSMutableArray *styles=[NSMutableArray array];
            for(uint32_t kind=1;kind<=4;kind++){
                UIAction *style=[UIAction actionWithTitle:titles[kind-1] image:[UIImage systemImageNamed:icons[kind-1]] identifier:nil handler:^(UIAction *a){
                    Editor *e=owner;if(!e || e->field.markedTextRange || kind==current)return;
                    if(e->activeRow!=selected)[e visitRow:selected];
                    if(e->activeRow!=selected)return;
                    if(![e setMarker:kind])[e showReceipt:@"Couldn’t change the bullet style" key:nil];
                    else if(editing && !contextKey){[e->field becomeFirstResponder];[e revealCaret];}
                }];
                style.state=kind==current?UIMenuElementStateOn:UIMenuElementStateOff;
                [styles addObject:style];
            }
            [actions addObject:[UIMenu menuWithTitle:@"Turn into" image:[UIImage systemImageNamed:@"textformat"] identifier:nil options:UIMenuOptionsSingleSelection children:styles]];
        }
    }
    NSArray *names = @[@"Add bullet",folded?@"Expand":@"Collapse",done?@"Reopen":@"Complete",@"Indent",@"Outdent"];
    NSArray *symbols = @[@"plus",folded?@"chevron.right":@"chevron.down",done?@"arrow.uturn.backward.circle":@"checkmark.circle",@"increase.indent",@"decrease.indent"];
    for (uint32_t op=labCopy?3:1;op<=5;op++) {
        if(outlineQuery && op!=3)continue;
        if(labCopy && !(op==3?([self canComplete:selected] || [self pendingMove]):[self labNest:selected operation:op]!=nil))continue;
        if(projected && op!=3)continue;
        if(snapshotMode && (op==1 || (op==3 && (policy&2))))continue;
        if ((op==2&&!branch)||(op==4&&!indent)||(op==5&&!outdent)||(group && op>=3)) continue;
        if(snapshotMode && !labCopy && op>=4){
            uint32_t pos[4]={0};
            if(local.locked || !blood_ios_nest(bookHandle,selected,rootKey,op,false,pos,4))continue;
        }
        [actions addObject:[UIAction actionWithTitle:names[op-1] image:[UIImage systemImageNamed:symbols[op-1]] identifier:nil handler:^(UIAction *a){
            Editor *e = owner;
            if(op>=4 && e && e->snapshotMode){
                if(contextKey && e->activeRow!=selected)[e visitRow:selected];
                if(e->activeRow==selected){[e change:op];[e showActiveRow];}
                return;
            }
            if(contextKey || (e && e->snapshotMode && op==3)){[e toggleRow:selected operation:op];return;}
            if (!e || e->activeRow!=selected) return;
            if(op==3 && marker)[e toggleLinked:selected];else [e change:op];
        }]];
    }
    if(selected!=rootKey&&!projected){
        [actions insertObject:[self starAction:selected] atIndex:0];
        if(canFocus)[actions insertObject:[UIAction actionWithTitle:@"Focus on this bullet…" image:[UIImage systemImageNamed:@"timer"] identifier:nil handler:^(UIAction *a){[owner focusOn:selected];}] atIndex:0];
        UIAction *bulletLink=[self copyNoteLink:selected];
        if(bulletLink)[actions insertObject:bulletLink atIndex:0];
        if(selected && snapshotMode && canCopy){
            LocalBook *book=local;
            sqlite3_int64 revision=book.revision;
            UIAction *copy=[UIAction actionWithTitle:@"Copy as Markdown" image:[UIImage systemImageNamed:@"doc.on.doc"] identifier:nil handler:^(UIAction *a){
                Editor *e=owner;
                if(!e)return;
                if(e->local!=book || book.revision!=revision || e->anchorKey){[e showReceipt:@"Nothing copied. Reopen bullet actions." key:nil];return;}
                [e copyMarkdownFor:[NSData dataWithBytes:&selected length:sizeof(selected)]];
            }];
            copy.subtitle=@"Includes hidden children and spoilers";
            [actions insertObject:copy atIndex:0];
        }
        if(snapshotMode && !outlineQuery && !local.locked && (!labCopy || (!(policy&2) && [self canQueueStructure])))[actions insertObject:[UIAction actionWithTitle:@"Mirror to…" image:[UIImage systemImageNamed:@"square.on.square"] identifier:nil handler:^(UIAction *a){[owner pickDestinationForMirror:selected];}] atIndex:0];
        uint32_t dailyActions=[self todayActions:selected];
        if(dailyActions){
            NSMutableArray *daily=[NSMutableArray array];
            for(uint32_t command=27;command<=28;command++)if(dailyActions&(1u<<command)){
                uint16_t label[64];uint32_t n=blood_ios_action_title(command,label,64);
                BOOL mirror=command==28;
                UIAction *option=[UIAction actionWithTitle:[[NSString alloc] initWithCharacters:label length:n] image:[UIImage systemImageNamed:mirror?@"square.on.square":@"arrow.right"] identifier:nil handler:^(UIAction *a){[owner sendToToday:selected mirror:mirror];}];
                option.subtitle=mirror?@"Keep it here and edit it in both places":@"Move this bullet and its children";
                [daily addObject:option];
            }
            [actions insertObject:daily.count==1?daily.firstObject:[UIMenu menuWithTitle:@"Add to Today" image:[UIImage systemImageNamed:@"calendar.badge.plus"] identifier:nil options:0 children:daily] atIndex:0];
        }
        if(canPresent && selected){
            UIAction *present=[UIAction actionWithTitle:@"Present this bullet" image:[UIImage systemImageNamed:@"play.rectangle"] identifier:nil handler:^(UIAction *a){[owner presentDeck:selected];}];
            present.subtitle=@"Includes folded branches";[actions addObject:present];
        }
        if(!snapshotMode || [self canSelectBranches])[actions insertObject:[UIAction actionWithTitle:@"Select bullets" image:[UIImage systemImageNamed:@"checkmark.circle"] identifier:nil handler:^(UIAction *a){[owner selectThrough:selected];}] atIndex:0];
        if([self canPickMove:selected] && !group)[actions insertObject:[UIAction actionWithTitle:policy&4?@"Move this mirror…":@"Move to…" image:[UIImage systemImageNamed:@"folder"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e||e->field.markedTextRange)return;
            if(contextKey)[e visitRow:selected];
            if(e->activeRow==selected)[e pickDestinationForMirror:0];
        }] atIndex:0];
        for(int direction=1;direction>=0;direction--){
            BOOL down=direction==1;
            uint32_t other=[self neighborFor:selected down:down];
            if(!other)continue;
            [actions insertObject:[UIAction actionWithTitle:down?@"Move down":@"Move up" image:[UIImage systemImageNamed:down?@"arrow.down":@"arrow.up"] identifier:nil handler:^(UIAction *a){
                [owner swapBullet:selected with:other down:down];
            }] atIndex:0];
        }
#if TARGET_OS_SIMULATOR
        if(sharedMenu && labCopy && !outlineQuery && (policy&6)==4 && !local.locked){
            UIAction *remove=[UIAction actionWithTitle:@"Remove this mirror…" image:[UIImage systemImageNamed:@"trash"] identifier:nil handler:^(UIAction *a){[owner openLabRemoving:selected];}];
            remove.attributes=UIMenuElementAttributesDestructive;
            if(![self canQueueStructure] || [local.lab[@"steps"] count] || [self peerUpdate]){
                remove.attributes|=UIMenuElementAttributesDisabled;remove.subtitle=@"Review pending changes first";
            }
            [actions addObject:remove];
        }
#endif
        if(snapshotMode && !outlineQuery && !labCopy && !local.locked && !(policy&2)){
            NSString *remove=[stars containsObject:@(selected)]?@"Remove this mirror…":@"Remove this mirror";
            UIAction *trash=[UIAction actionWithTitle:policy&4?remove:@"Move to Trash…" image:[UIImage systemImageNamed:@"trash"] identifier:nil handler:^(UIAction *a){[owner trashBranch:selected confirm:NO];}];
            trash.attributes=UIMenuElementAttributesDestructive;
            [actions addObject:trash];
        }
    }
    uint32_t creatorKey=contextKey || editing?selected:rootKey;
    if([self creator:creatorKey part:1]){
        UIAction *from=[UIAction actionWithTitle:[@"Find all notes from " stringByAppendingString:[self creator:creatorKey part:0]] image:[UIImage systemImageNamed:@"magnifyingglass"] identifier:nil handler:^(UIAction *a){[owner sourceInfo:creatorKey];}];
        [(contextKey || editing?actions:items) addObject:from];
    }
    if(display)[(contextKey || editing?actions:items) insertObject:display atIndex:0];
    if(contextKey)return actions;
    if(!snapshotMode&&!editing&&visibleKeys.count>(rootKey?1:0)){
        [items addObject:[UIAction actionWithTitle:@"Select bullets" image:[UIImage systemImageNamed:@"checkmark.circle"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e)return;
            for(UIView *line in e->lines)if(line.tag && line.tag!=e->rootKey && CGRectIntersectsRect(line.frame,e->paper.bounds)){
                [e selectThrough:(uint32_t)line.tag];return;
            }
            if(e->activeRow!=e->rootKey&&CGRectIntersectsRect(e->field.frame,e->paper.bounds))[e selectThrough:e->activeRow];
        }]];
    }
    if(local)[items addObject:[self transferMenu]];
#if TARGET_OS_SIMULATOR
    if(local&&!local.locked&&[NSUserDefaults.standardUserDefaults boolForKey:@"SyncLab"]){
        BOOL shared=[NSUserDefaults.standardUserDefaults stringForKey:[local.name stringByAppendingString:@".labBase"]]!=nil;
        [items addObject:[UIAction actionWithTitle:shared?@"Sync test outline…":@"Open shared test outline…" image:[UIImage systemImageNamed:@"arrow.triangle.2.circlepath"] identifier:nil handler:^(UIAction *a){[owner openLab];}]];
    }
#endif
    uint32_t dummy=0;
    uint32_t count=([NSUserDefaults.standardUserDefaults integerForKey:@"DisabledPlugins"]&4)?0:blood_ios_litany(bookHandle,selected,&dummy,0);
    if(count){
        NSMutableData *binding=[NSMutableData dataWithLength:count*4];
        blood_ios_litany(bookHandle,selected,binding.mutableBytes,count);
        [items insertObject:[UIAction actionWithTitle:@"Read litany" image:[UIImage systemImageNamed:@"book"] identifier:nil handler:^(UIAction *a){[owner readLitany:binding];}] atIndex:0];
    }
    if(!snapshotMode && !scribble && blood_ios_origin(selected))[actions addObject:[UIAction actionWithTitle:@"Show origin" image:[UIImage systemImageNamed:@"info.circle"] identifier:nil handler:^(UIAction *a){[owner sourceInfo:selected];}]];
    if(editing)[groups insertObject:[UIMenu menuWithTitle:[self titleForKey:selected]?:@"Bullet" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:actions] atIndex:0];
    [groups addObject:[UIMenu menuWithTitle:@"" image:nil identifier:nil options:UIMenuOptionsDisplayInline children:items]];
    [groups addObject:[self deviceMenu]];
    return groups;
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    [paper.superview layoutIfNeeded];
    if (paper && !switching && (measuredWidth!=paper.bounds.size.width || measuredHeight!=paper.bounds.size.height)) {
        // Newly made preview views must not inherit the keyboard's frame animation.
        [UIView performWithoutAnimation:^{ [self rebuildRows]; [self revealCaret]; }];
        [self alignSpotlight];
    }
    if (mask && matches.count) [self layoutCommands];
}
- (void)revealCaret {
    if (!paper || !field.isFirstResponder || !field.selectedTextRange) return;
    CGRect rect=[field convertRect:[field caretRectForPosition:field.selectedTextRange.end] toView:paper];
    if(field.frame.size.height+24<=paper.bounds.size.height-paper.adjustedContentInset.bottom-paper.adjustedContentInset.top)rect=field.frame;
    [paper scrollRectToVisible:CGRectInset(rect,0,spotlight?-4:-12) animated:NO];
}
- (void)alignSpotlight {
    if(!spotlight || !paper || !field.isFirstResponder)return;
    // Wait for UIKit to place the tapped caret. Never chase the caret on each
    // keystroke or when a selection handle moves across a wrapped paragraph.
    uint32_t row=activeRow,mirror=activeMirror,slot=mirrorSlot;
    BOOL animate=tappingRow && !UIAccessibilityIsReduceMotionEnabled();
    dispatch_async(dispatch_get_main_queue(),^{
        Editor *e=self;
        if(!e->spotlight || e->activeRow!=row || e->activeMirror!=mirror || e->mirrorSlot!=slot || !e->field.isFirstResponder ||
           e->field.markedTextRange || e->field.selectedRange.length || e->paper.dragging || e->paper.decelerating)return;
        UIScrollView *view=e->paper;
        CGFloat height=view.bounds.size.height-view.adjustedContentInset.bottom;
        if(e->field.bounds.size.height+24>height)return;
        CGFloat target=e.view.bounds.size.width>=768 ? CGRectGetMidY(e->field.frame)-height/2 : CGRectGetMinY(e->field.frame)-5;
        CGFloat top=MAX(0,MIN(target,view.contentSize.height-height));
        if(fabs(view.contentOffset.y-top)>1)[view setContentOffset:CGPointMake(0,top) animated:animate];
    });
}
- (void)indexRows {
    [self indexRowsKeeping:field.isFirstResponder?(activeMirror?:activeRow):0];
}
- (NSData *)projectRows:(uint32_t)keep {
    NSUInteger n=rowIndex.length/16;
    NSData *q=[outlineQuery dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint16_t blank=0;
    NSMutableData *result=[NSMutableData dataWithLength:n*4];
    if(blood_ios_project_view(bookHandle,rootKey,q.bytes?:&blank,q.length/2,keep,!hideCompleted,returningRow,result.mutableBytes,n)!=n)return nil;
    return result;
}
- (NSArray *)recoveryActions {
    __weak Editor *owner=self;
    NSMutableArray *actions=[NSMutableArray array];
    void (^offer)(NSString *,NSString *,uint32_t,BOOL)=^(NSString *title,NSString *query,uint32_t root,BOOL show){
        NSData *q=[query dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint32_t first=0,n=blood_ios_find_view(self->bookHandle,root,q.bytes,q.length/2,show,&first,1);
        // Global Find includes a matching page title; its outline does not.
        if(n && root && first==self->scope[0])n--;
        if(!n)return;
        NSString *label=[NSString stringWithFormat:@"%@ · %u %@",title,n,n==1?@"match":@"matches"];
        [actions addObject:[UIAction actionWithTitle:label image:nil identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e || e->field.markedTextRange)return;
            [e storeRow];[e->field resignFirstResponder];
            if(show && e->hideCompleted){[e toggleCompletedVisibility];return;}
            e->rootKey=root;e->outlineQuery=query;e->activeMirror=0;e->mirrorPath=nil;
            [e indexRowsKeeping:0];[e loadRow:e->visibleKeys.firstObject.unsignedIntValue selection:NSMakeRange(0,0)];
            e->paper.contentOffset=CGPointZero;[e rebuildRows];
        }]];
    };
    if(!outlineQuery){
        [actions addObject:[UIAction actionWithTitle:@"Show completed" image:nil identifier:nil handler:^(UIAction *a){[owner toggleCompletedVisibility];}]];
        return actions;
    }
    if(hideCompleted)offer(@"Show completed",outlineQuery,rootKey,YES);
    if(rootKey)offer(@"Search Home",outlineQuery,0,!hideCompleted);
    for(NSArray *group in [OutlineFind availableFilters:snapshotMode])for(NSArray *pair in group){
        if(actions.count>=2 || !FindTerm(outlineQuery,pair[1],0,NULL))continue;
        NSString *next=nil;FindTerm(outlineQuery,pair[1],3,&next);
        if(next.length)offer([@"Remove " stringByAppendingString:pair[0]],next,rootKey,!hideCompleted);
    }
    [actions addObject:[UIAction actionWithTitle:@"Edit search" image:nil identifier:nil handler:^(UIAction *a){[owner openFind];}]];
    [actions addObject:[UIAction actionWithTitle:@"Clear filter" image:nil identifier:nil handler:^(UIAction *a){[owner goBack];}]];
    return actions;
}
- (void)foldPage:(uint32_t)page collapsed:(BOOL)collapsed {
    if(page!=rootKey || field.markedTextRange || local.locked || labCopy || outlineQuery || anchorKey || emptyDay || [self pendingDayText])return;
    [self storeRow];
    if(local.unsaved || (activeRow && ![storedText isEqual:field.text]))return;
    NSData *before=projection?:[self projectRows:0];
    uint32_t result=blood_ios_fold_view(bookHandle,page,collapsed);
    if(!result){[self showReceipt:@"Couldn’t change this view" key:nil];return;}
    if(result==1){[self showReceipt:collapsed?@"Already collapsed":@"Already expanded" key:nil action:ViewNotice];return;}
    [self clearReceipt];
    [self saveOutline];
    [self indexRows];
    // A mirror's physical row can survive even if its active child is hidden.
    // Resolve the path after the folds before reusing the live text view.
    if(activeMirror && [visibleKeys containsObject:@(activeMirror)]){
        if(blood_ios_mirror_slot(bookHandle,activeMirror,mirrorPath.bytes,mirrorPath.length/4,0,256))
            [self loadRow:activeRow selection:field.selectedRange];
        else [self visitRow:activeMirror];
    }else [self restoreVisibleEditor:before];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,collapsed?@"Branches collapsed":@"Branches expanded");
}
- (void)toggleCompletedVisibility {
    if(field.markedTextRange || anchorKey || emptyDay || [self pendingDayText])return;
    [self storeRow];
    NSData *before=projection?:[self projectRows:0];
    hideCompleted=!hideCompleted;returningRow=0;
    [NSUserDefaults.standardUserDefaults setBool:hideCompleted forKey:@"HideCompleted"];
    [self indexRows];
    [self restoreVisibleEditor:before];
}
- (void)restoreVisibleEditor:(NSData *)before {
    uint32_t key=activeMirror?:activeRow;
    if([visibleKeys containsObject:@(key)] && !(hideCompleted && activeMirror)){
        [self rebuildRows];return;
    }
    NSData *after=projection?:[self projectRows:0];
    uint32_t next=before?blood_ios_project_focus(bookHandle,key,before.bytes,before.length/4,after.bytes,after.length/4):0;
    activeMirror=0;mirrorPath=nil;
    [self loadRow:next?:visibleKeys.firstObject.unsignedIntValue selection:NSMakeRange(0,0)];
    if(activeRow && field.isFirstResponder)[self revealCaret];
}
- (void)indexRowsKeeping:(uint32_t)keep {
    weekStrip.tag=0;
    uint32_t dummy=0,n=blood_ios_index(bookHandle,&dummy,0);
    rowIndex=[NSMutableData dataWithLength:n*(snapshotMode?24:20)];
    blood_ios_index(bookHandle,rowIndex.mutableBytes,rowIndex.length/4);
    completedRows=[rowIndex subdataWithRange:NSMakeRange(n*16,n*4)];
    if(snapshotMode)ordinals=[rowIndex subdataWithRange:NSMakeRange(n*20,n*4)];
    rowIndex.length=n*16;
    const uint32_t *idx=rowIndex.bytes;
    NSMutableArray *keys=[NSMutableArray array];
    if(!blood_ios_scope(bookHandle,rootKey,scope,4)) {rootKey=0;outlineQuery=nil;blood_ios_scope(bookHandle,0,scope,4);}
    backlinkCount=rootKey?blood_ios_backlinks(bookHandle,rootKey,&dummy,0):0;
    appendAnchor=rootKey;
    projection=nil;matchCount=hiddenMatches=0;
    if(outlineQuery || hideCompleted)projection=[self projectRows:keep];
    openBranches=nil;
    if(hideCompleted){
        NSMutableData *branches=[NSMutableData dataWithLength:n*4];
        if(blood_ios_open_branches(bookHandle,branches.mutableBytes,n)==n)openBranches=branches;
    }
    BOOL editingOutside=NO;
    const uint32_t *roles=projection.bytes;
    for (uint32_t i=scope[0];i<scope[1];i=!roles && idx[4*i]!=rootKey && idx[4*i+2]?idx[4*i+3]:i+1){
        if(roles && !roles[i])continue;
        if(roles && roles[i]==3)matchCount++;
        if(roles && roles[i]==4 && field.isFirstResponder && (i+1>=idx[4*i+3] || !roles[i+1]))editingOutside=YES;
        [keys addObject:@(idx[4*i])];
        if(!rootKey && !idx[4*i+1])appendAnchor=idx[4*i];
    }
    if(outlineQuery && hideCompleted && matchCount){
        NSData *q=[outlineQuery dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint32_t first=0,all=blood_ios_find_view(bookHandle,rootKey,q.bytes,q.length/2,1,&first,1);
        if(all && rootKey && first==scope[0])all--;
        if(all>matchCount)hiddenMatches=all-matchCount;
    }
    if(outlineQuery||!snapshotMode||labCopy||local.locked||!blood_ios_can_insert(bookHandle,appendAnchor,rootKey?3:2))appendAnchor=0;
    visibleKeys=keys;
    if(editingOutside && !retainedEditor)UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"No longer matches. Hidden when you finish editing.");
    retainedEditor=editingOutside;
    filterRecovery=(!emptyDay && keys.count<=(rootKey?1:0) && (outlineQuery || (hideCompleted && scope[1]>scope[0]+!!rootKey)))?[self recoveryActions]:nil;
    [self updatePath];
}
- (void)showActiveRow {
    // A long jump can discover several screens of wrapped text above
    // the destination. Recheck the measured frame after each layout.
    for(int i=0;i<5;i++) {
        CGFloat inset=[self pinnedWeekHeight];
        CGRect target=CGRectMake(0,field.frame.origin.y-inset,1,MIN(field.bounds.size.height+inset,paper.bounds.size.height));
        if(CGRectContainsRect(paper.bounds,target))break;
        [paper scrollRectToVisible:target animated:NO];
        [self rebuildRows];
    }
}
- (void)scrollViewDidScroll:(UIScrollView *)scroll {
    if(scroll==commands){
        CAGradientLayer *fade=(CAGradientLayer *)commands.layer.mask;
        if(!fade)return;
        CGColorRef opaque=UIColor.blackColor.CGColor, clear=UIColor.clearColor.CGColor;
        BOOL top=scroll.contentOffset.y>1, bottom=CGRectGetMaxY(scroll.bounds)<scroll.contentSize.height-1;
        [CATransaction begin];[CATransaction setDisableActions:YES];
        fade.frame=scroll.bounds;
        fade.colors=@[(__bridge id)(top?clear:opaque),(__bridge id)opaque,(__bridge id)opaque,(__bridge id)(bottom?clear:opaque)];
        [CATransaction commit];return;
    }
    if(scroll!=paper)return;
    if(weekStrip)[self positionWeek];
    if(fabs(paper.contentOffset.y-windowTop)>220)[self rebuildRows];
}
- (CGFloat)pinnedWeekHeight {
    return field.isFirstResponder || ReadingFont().pointSize>24 || UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory) ? 0 : weekStrip.bounds.size.height;
}
- (void)positionWeek {
    // Keep row coordinates stable when the keyboard changes height. While
    // writing, let the calendar scroll away instead of removing 110pt above
    // the line under the finger. Pin it again when reading long days.
    CGRect frame=weekStrip.frame;
    frame.origin.y=[self pinnedWeekHeight]?MAX(0,paper.contentOffset.y):0;
    weekStrip.subviews.firstObject.hidden=frame.origin.y<=0;
    weekStrip.frame=frame;
}
- (NodeText *)readOnlyRow:(uint32_t)position buffer:(NSMutableData *)buf width:(CGFloat)w title:(BOOL)title muted:(BOOL)muted {
    uint32_t source[5];
    if(!blood_ios_row(bookHandle,position,false,buf.mutableBytes,maxUnits,source,5))return nil;
    NSTextStorage *storage=[NSTextStorage new]; InlineLayout *layout=[InlineLayout new];
    [storage addLayoutManager:layout];
    NSTextContainer *container=[[NSTextContainer alloc] initWithSize:CGSizeMake(w,CGFLOAT_MAX)];
    container.widthTracksTextView=YES; [layout addTextContainer:container];
    NodeText *preview=[[NodeText alloc] initWithFrame:CGRectMake(0,0,w,44) textContainer:container];
    preview.pageTitle=title;preview.completed=!!source[3];preview.muted=muted;
    preview.backgroundColor=UIColor.clearColor;preview.editable=NO;preview.selectable=NO;
    preview.userInteractionEnabled=NO;preview.scrollEnabled=NO;preview.textContainerInset=field.textContainerInset;
    preview.text=[[NSString alloc] initWithCharacters:buf.bytes length:source[0]];
    NSMutableData *flags=[NSMutableData dataWithLength:source[0]*2];uint32_t bounds[2]={UINT32_MAX,UINT32_MAX};
    if(source[0] && blood_ios_style(buf.bytes,source[0],0,0,bounds,2,flags.mutableBytes,source[0],disabledPlugins))
        RenderRuns(self,preview,[NSMutableArray array],flags.bytes);
    return preview;
}
- (void)configurePreview:(NodeText *)preview inRow:(UIView *)label {
    [label addGestureRecognizer:[[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(openInline:)]];
    if(scribble)return;
    if([preview.text containsString:@"[["])[label addGestureRecognizer:[[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(openInline:)]];
    NSMutableArray *actions=[NSMutableArray array];
    __weak Editor *owner=self;
    for(LinkPencil *chip in preview.subviews){
        if(![chip isKindOfClass:LinkPencil.class] || chip.hidden)continue;
        uint32_t target=chip.linkedRow;
        if(target){
            [actions addObject:[[UIAccessibilityCustomAction alloc] initWithName:[@"Open " stringByAppendingString:chip.accessibilityLabel] actionHandler:^BOOL(UIAccessibilityCustomAction *action){[owner openBranch:target query:nil here:NO];return YES;}]];
        }else if(chip.tag==32){
            NSRange range=chip.destination;
            NSString *token=[preview.text substringWithRange:range];
            if(![token containsString:@"](files/"])continue;
            uint32_t key=(uint32_t)label.tag,mirror=preview.mirror,slot=preview.slot;
            label.accessibilityLabel=[label.accessibilityLabel stringByAppendingFormat:@", %@",chip.accessibilityLabel];
            [actions addObject:[[UIAccessibilityCustomAction alloc] initWithName:chip.accessibilityLabel actionHandler:^BOOL(UIAccessibilityCustomAction *action){
                Editor *e=owner;
                if(!e || e->scribble || e->field.markedTextRange || e.presentedViewController)return NO;
                [e visitRow:key mirror:mirror slot:slot];
                if(e->activeRow!=key || e->activeMirror!=mirror || NSMaxRange(range)>e->field.text.length || ![[e->field.text substringWithRange:range] isEqual:token])return NO;
                [e showPlugin:range];return YES;
            }]];
        }
    }
    label.accessibilityCustomActions=actions;
}
- (CGFloat)layoutEditorAt:(CGPoint)point width:(CGFloat)w completed:(BOOL)done muted:(BOOL)muted places:(uint32_t)places {
    BOOL title=!emptyDay && !activeMirror && activeRow==rootKey;
    BOOL changed=field.completed!=done || field.pageTitle!=title || field.muted!=muted;
    field.completed=done;field.pageTitle=title;field.muted=muted;
    UIButton *complete=(UIButton *)bar.arrangedSubviews[11];
    complete.accessibilityLabel=done?@"Reopen":@"Complete";
    [complete setImage:[UIImage systemImageNamed:done?@"arrow.uturn.backward.circle":@"checkmark.circle" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:17 weight:UIImageSymbolWeightLight]] forState:UIControlStateNormal];
    field.accessibilityHint=activeMirror?@"Edits update the original and all mirrors":places>1?[NSString stringWithFormat:@"Appears in %u places",places]:nil;
    if(snapshotMode && !field.editable)field.accessibilityHint=[self protectionReason:activeRow];
    field.layer.cornerRadius=8;
    field.layer.borderColor=[AccentInk() colorWithAlphaComponent:.55].CGColor;
    field.layer.borderWidth=places>1&&(field.isFirstResponder||[trail.lastObject[@"source"] unsignedIntValue]==activeRow)?1:0;
    field.accessibilityLabel=activeMirror?(done?@"Completed bullet in mirror":@"Bullet in mirror"):title?(done?@"Completed page title":@"Page title"):(done?@"Completed bullet":@"Bullet");
    if(title)field.accessibilityTraits|=UIAccessibilityTraitHeader;else field.accessibilityTraits&=~UIAccessibilityTraitHeader;
    // Link widths and caret rectangles must use the final text column.
    if((changed||field.bounds.size.width!=w) && !field.markedTextRange){
        field.frame=CGRectMake(point.x,point.y,w,MAX(RowMinimum,field.bounds.size.height));
        [self refresh];
    }
    CGFloat h=MAX(RowMinimum,ceil([field sizeThatFits:CGSizeMake(w,CGFLOAT_MAX)].height));
    if(!field.text.length)h=MAX(h,ceil(ReadingFont().lineHeight)+2*RowPadding);
    editorHeight=h;
    field.frame=CGRectMake(point.x,point.y,w,h); [field setNeedsLayout];
    return h;
}
- (CGFloat)mediaBelow:(NodeText *)text key:(uint32_t)key mirror:(uint32_t)mirror slot:(uint32_t)slot at:(CGPoint)point locked:(BOOL)locked {
    if(scribble)return 0;
    if(snapshotMode && !anchorKey && !(disabledPlugins&EmbedsOff) && blood_ios_kind(bookHandle,key)==5){
        NSURL *url=PlayerAddress([text.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding]);
        NSString *name=PlayerName(url);
        if(name){
            __weak Editor *owner=self;
            UIButtonConfiguration *style=UIButtonConfiguration.grayButtonConfiguration;
            BOOL external=[name isEqual:@"X"];
            if(!UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))
                style.image=[UIImage systemImageNamed:external?@"arrow.up.right.square":@"play.circle"];
            style.imagePadding=10;
            style.title=external?@"Open on X":[NSString stringWithFormat:@"Load %@ player",name];
            style.subtitle=[NSString stringWithFormat:@"Asks before contacting %@",name];
            style.titleLineBreakMode=NSLineBreakByWordWrapping;
            style.subtitleLineBreakMode=NSLineBreakByWordWrapping;
            style.baseForegroundColor=AccentInk();style.titleAlignment=UIButtonConfigurationTitleAlignmentLeading;
            style.cornerStyle=UIButtonConfigurationCornerStyleFixed;style.background.cornerRadius=12;
            UIButton *card=[UIButton buttonWithConfiguration:style primaryAction:[UIAction actionWithHandler:^(UIAction *a){
                Editor *e=owner;
                if(!e || e->scribble || e->anchorKey || e->field.markedTextRange || e.presentedViewController || (e->disabledPlugins&EmbedsOff))return;
                [e->field resignFirstResponder];
                if(e->activeRow!=key || e->activeMirror!=mirror)[e visitRow:key mirror:mirror slot:slot];
                if(e->activeRow==key && e->activeMirror==mirror && [e->playerURL isEqual:url] && blood_ios_kind(e->bookHandle,key)==5)[e offerPlayer];
            }]];
            card.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
            card.accessibilityLabel=style.title;
            card.accessibilityHint=style.subtitle;
            point.x+=text.textContainerInset.left+text.textContainer.lineFragmentPadding;
            CGFloat w=MIN(352,paper.bounds.size.width-point.x-16);
            CGFloat h=MAX(56,ceil([card sizeThatFits:CGSizeMake(w,CGFLOAT_MAX)].height));
            card.frame=CGRectMake(point.x,point.y,w,h);[paper addSubview:card];[lines addObject:card];
            return h+8;
        }
    }
    if(![text.text containsString:@"](images/"])return 0;
    if(!imageCache){imageCache=[NSCache new];imageCache.totalCostLimit=24*1024*1024;}
    point.x+=text.textContainerInset.left+text.textContainer.lineFragmentPadding;
    CGFloat height=0,available=MAX(1,paper.bounds.size.width-point.x-16);
    NSUInteger index=0;
    __weak Editor *owner=self;
    // Reuse the runs Blood actually rendered, not image-like text inside code.
    NSMutableArray<LinkPencil *> *pictures=[NSMutableArray array];
    for(UIView *v in text.subviews)if([v isKindOfClass:LinkPencil.class] && !v.hidden){
        LinkPencil *chip=(LinkPencil *)v;
        NSRange r=chip.destination;
        if(NSMaxRange(r)<=text.text.length && r.length && [text.text characterAtIndex:r.location]=='!' && [[text.text substringWithRange:r] containsString:@"](images/"])[pictures addObject:chip];
    }
    [pictures sortUsingComparator:^NSComparisonResult(LinkPencil *a,LinkPencil *b){return [@(a.destination.location) compare:@(b.destination.location)];}];
    for(LinkPencil *chip in pictures){
        index++;
        NSRange r=chip.destination;
        NSString *token=[text.text substringWithRange:r],*name=AttachmentID(token);
        UIImage *image=[imageCache objectForKey:name];
        if(!image){
            if(!snapshotMode && [name isEqual:@"12345678-1234-1234-1234-123456789012.png"])image=[UIImage imageNamed:@"map.png"];
            else image=ImagePreview([local attachment:name],name.pathExtension,NULL);
            if(image)[imageCache setObject:image forKey:name cost:CGImageGetBytesPerRow(image.CGImage)*CGImageGetHeight(image.CGImage)];
        }
        NSString *size=ImageWidth(token);
        CGFloat w=!image?available:[size isEqual:@"thumbnail"]?MIN(96,available):available*size.doubleValue/100;
        if(image)w=MIN(w,420*image.size.width/MAX(1,image.size.height));
        BOOL replace=!locked && local && !labCopy && !local.locked;
        CGFloat h=image?w*image.size.height/MAX(1,image.size.width):replace?62:48;
        CGFloat target=MAX(44,h);
        BOOL below=image && MAX(44,w)+44>available;
        if(point.y+height+target>=paper.bounds.origin.y-360 && point.y+height<=CGRectGetMaxY(paper.bounds)+360){
            UIButton *button=[UIButton buttonWithType:UIButtonTypeCustom];
            button.frame=CGRectMake(point.x,point.y+height,MAX(44,w),target);
            NSString *alt=[token substringWithRange:NSMakeRange(2,[token rangeOfString:@"]"].location-2)];
            NSString *label=alt.length?alt:@"Image";
            UIAction *options=[UIAction actionWithHandler:^(UIAction *a){
                Editor *e=owner;if(!e || e->scribble || e->field.markedTextRange || e.presentedViewController)return;
                [e visitRow:key mirror:mirror slot:slot];
                if(e->activeRow==key && e->activeMirror==mirror && NSMaxRange(r)<=e->field.text.length && [[e->field.text substringWithRange:r] isEqual:token])[e showPlugin:r];
            }];
            if(image){
                UIImageView *view=[[UIImageView alloc] initWithImage:image];
                view.frame=CGRectMake(0,(target-h)/2,w,h);view.contentMode=UIViewContentModeScaleAspectFit;
                view.clipsToBounds=YES;view.layer.cornerRadius=MIN(12,w*.05);[button addSubview:view];
                button.accessibilityLabel=[@"View " stringByAppendingString:label];
                button.accessibilityValue=size;
                [button addAction:[UIAction actionWithHandler:^(UIAction *a){
                    Editor *e=owner;if(!e || e->scribble || e->field.markedTextRange || e.presentedViewController)return;
                    [e->field resignFirstResponder];
                    NSData *bytes=[e->local attachment:name];
                    if(!bytes && !e->snapshotMode && [name isEqual:@"12345678-1234-1234-1234-123456789012.png"])bytes=UIImagePNGRepresentation(image);
                    if(!ImagePreview(bytes,name.pathExtension,NULL)){[e->imageCache removeObjectForKey:name];[e rebuildRows];return;}
                    [e openBytes:bytes named:ImageName(alt,name.pathExtension)];
                }] forControlEvents:UIControlEventTouchUpInside];
            } else {
                UIButtonConfiguration *config=UIButtonConfiguration.grayButtonConfiguration;
                config.image=[UIImage systemImageNamed:@"photo.badge.exclamationmark"];config.imagePadding=6;
                NSString *status=[NSString stringWithFormat:@"Image %lu · Unavailable",(unsigned long)index];
                config.title=replace?(alt.length?[NSString stringWithFormat:@"%lu · %@",(unsigned long)index,alt]:[NSString stringWithFormat:@"Image %lu",(unsigned long)index]):status;
                config.titleLineBreakMode=NSLineBreakByTruncatingTail;config.baseForegroundColor=UIColor.secondaryLabelColor;
                config.cornerStyle=UIButtonConfigurationCornerStyleFixed;config.background.cornerRadius=12;
                config.titleAlignment=UIButtonConfigurationTitleAlignmentLeading;
                if(replace)config.attributedSubtitle=[[NSAttributedString alloc] initWithString:@"Unavailable · Repair…" attributes:@{NSForegroundColorAttributeName:AccentInk()}];
                button.maximumContentSizeCategory=UIContentSizeCategoryExtraLarge;
                button.configuration=config;button.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
                button.accessibilityLabel=alt.length?[NSString stringWithFormat:@"%@. %@",status,alt]:status;
                if(replace){button.accessibilityHint=@"Choose image";[button addAction:options forControlEvents:UIControlEventTouchUpInside];}
                else {button.userInteractionEnabled=NO;button.accessibilityTraits=UIAccessibilityTraitStaticText;}
            }
            [paper addSubview:button];[lines addObject:button];
            if(image){
                UIButton *more=[UIButton buttonWithType:UIButtonTypeSystem];
                CGFloat edge=MAX(44,w);
                more.frame=CGRectMake(point.x+(below?MAX(0,edge-44):edge),point.y+height+(below?target:0),44,44);
                UIImage *dots=[UIImage systemImageNamed:@"ellipsis.circle.fill" withConfiguration:[UIImageSymbolConfiguration configurationWithPaletteColors:@[UIColor.whiteColor,[UIColor.blackColor colorWithAlphaComponent:.64]]]];
                [more setImage:dots forState:UIControlStateNormal];more.accessibilityLabel=[@"Image options. " stringByAppendingString:label];
                [more addAction:options forControlEvents:UIControlEventTouchUpInside];[paper addSubview:more];[lines addObject:more];
            }
        }
        height+=target+8+(below?44:0);
    }
    return height;
}
- (void)rebuildRows {
    if (!paper || paper.bounds.size.width<180 || switching || layingOut) return;
    [previewTimer invalidate];
    layingOut=YES; windowTop=paper.contentOffset.y;
    measuredHeight=paper.bounds.size.height;
    // When type grows, a selected row near the bottom can disappear even
    // if the first visible row stays anchored. Prefer the visible selection.
    uint32_t reading=0;
    CGFloat gap=0;
    // A keyboard step may skip an entire expanded branch beyond the render window.
    if(selectionTarget && selectedBranches){
        // Before the first selection the row has a dot, not a checkmark.
        BOOL rendered=NO;
        for(UIView *v in lines)if(v.tag==selectionTarget && ([v.accessibilityIdentifier isEqual:@"outline-selection"] || [v.accessibilityIdentifier isEqual:@"outline-dot"])){rendered=YES;break;}
        if(!rendered){reading=selectionTarget;gap=measuredHeight*.3;}
        selectionTarget=0;
    }
    if(!measuredWidth && selectedBranches)for(UIView *v in lines){
        if([v.accessibilityIdentifier isEqual:@"outline-selection"] && (v.accessibilityTraits&UIAccessibilityTraitSelected) && CGRectIntersectsRect(paper.bounds,v.frame)){
            reading=(uint32_t)v.tag;gap=MIN(measuredHeight*.35,MAX(0,v.frame.origin.y-windowTop));break;
        }
    }
    for (UIView *v in lines) [v removeFromSuperview];
    [lines removeAllObjects];
    NSMutableData *buf=[NSMutableData dataWithLength:2*maxUnits];
    CGFloat y=0, width=paper.bounds.size.width,adjust=0;
    CGFloat body=ReadingFont().pointSize;
    BOOL large=body>24;
    // Anchor the reading position to a physical row across Dynamic Type
    // changes. Reusing a pixel offset after rewrapping loses the reader's place.
    const uint32_t *roles=projection.bytes;
    if(!reading && !measuredWidth && windowTop>0 && !field.isFirstResponder && heights.count){
        const uint32_t *old=rowIndex.bytes;
        CGFloat top=weekStrip?weekStrip.bounds.size.height+6:0;
        CGFloat edge=windowTop+(weekStrip.frame.origin.y>0?weekStrip.bounds.size.height:0);
        for(uint32_t i=scope[0];i<scope[1];i=!roles && old[4*i]!=rootKey && old[4*i+2]?old[4*i+3]:i+1){
            if(roles && !roles[i])continue;
            CGFloat h=MAX(RowMinimum,heights[@(old[4*i])].doubleValue);
            if(top+h>edge+1){reading=old[4*i];gap=top-edge;break;}
            top+=h;
        }
    }
    if (width!=measuredWidth) { [heights removeAllObjects]; measuredWidth=width; }
    uint32_t day=emptyDay?:(rootKey?blood_ios_day_key(bookHandle,rootKey):0);
    y=[self layoutWeek:day width:width];
    // Size the scroll range to the whole window. UIKit can clamp the offset
    // before layout when the keyboard leaves, shifting the first or last row.
    BOOL following=spotlight && !anchorKey;
    CGFloat pad=following ? self.view.bounds.size.height/2 : 0;
    adjust+=pad-spotlightPad;
    spotlightPad=pad;
    y+=pad;
    if(emptyDay){
        UILabel *title=[UILabel new];title.numberOfLines=0;title.text=[self fullDay:day];
        title.font=[UIFont systemFontOfSize:body*(large?1:1.15) weight:UIFontWeightBold];title.accessibilityTraits|=UIAccessibilityTraitHeader;
        CGFloat height=ceil([title sizeThatFits:CGSizeMake(width-42,CGFLOAT_MAX)].height);
        title.frame=CGRectMake(21,y+8,width-42,height);[paper addSubview:title];[lines addObject:title];
        y+=MAX(52,height+24);
    }
    __weak Editor *owner=self;
    uint32_t span[2]={0};
    if (anchorKey && !selectedBranches) {
        uint32_t count=blood_ios_selection(bookHandle,anchorKey,edgeKey,span,2);
        selectionCount.text=[NSString stringWithFormat:@"%u selected",count];
    }
    const uint32_t *roots=selectedBranches.bytes;
    NSUInteger selectedIndex=0,selectedEnd=0;
    UIButton *previousPick=nil;
    const uint32_t *idx=rowIndex.bytes;
    const uint32_t *completed=completedRows.bytes;
    uint32_t mutedUntil=0;
    CGFloat step=large?20:24,start=large?36:41;
    // Move the ink toward the text without covering the first glyph.
    CGFloat inkOffset=TARGET_OS_MACCATALYST?8:4;
    CGFloat dotInset=22-inkOffset-field.textContainerInset.left-field.textContainer.lineFragmentPadding;
    UIColor *dotInk=UIAccessibilityDarkerSystemColorsEnabled()?UIColor.labelColor:Palette(0x565656,0xb5b5b5);
    // Reserve more than a word of text beside creator, mirror and fold controls
    // at large reading sizes. Deeper levels still get a numeric depth marker.
    CGFloat textAndControls=MAX(240,MIN(width-start-40,body*4+140));
    NSUInteger levels=snapshotMode?MIN(6,MAX(0,floor((width-textAndControls-start)/step))):6;
    BOOL guides=![NSUserDefaults.standardUserDefaults boolForKey:@"HideIndentGuides"];
    NSRange lit=NSMakeRange(0,0);
    for (uint32_t i=scope[0];!emptyDay && i<scope[1];) {
        uint32_t key=idx[4*i];
        if(roles && !roles[i]){i++;continue;}
        BOOL pickedRoot=selectedIndex<selectedBranches.length/4 && roots[selectedIndex]==key;
        if(pickedRoot){selectedIndex++;selectedEnd=idx[4*i+3];}
        if(completed[i])mutedUntil=MAX(mutedUntil,idx[4*i+3]);
        CGFloat estimate=MAX(RowMinimum,heights[@(key)].doubleValue);
        if(key==reading)adjust=y-[self pinnedWeekHeight]-gap-windowTop;
        if (key!=(activeMirror?:activeRow) && (y+estimate<windowTop+adjust-360 || y>CGRectGetMaxY(paper.bounds)+adjust+360)) {
            y+=estimate; i=!roles && key!=rootKey && idx[4*i+2]?idx[4*i+3]:i+1; continue;
        }
        uint32_t d[5]; if (!blood_ios_row(bookHandle,i,true,buf.mutableBytes,maxUnits,d,5)) break;
        NSString *name=scribble?@"Hidden note":[[NSString alloc] initWithCharacters:buf.bytes length:d[0]];
        d[1]-=scope[2];
        if(key==rootKey || outlineQuery)d[2]=0;
        BOOL branch=key!=rootKey && d[4]>i+1;
        uint32_t policy=snapshotMode?blood_ios_row_policy(bookHandle,key):0;
        uint32_t places=snapshotMode?blood_ios_occurrences(bookHandle,key):0;
        NSString *protection=(policy&2)?[self protectionReason:key]:(policy&4)?@"Mirror":nil;
        uint32_t children[256*5];
        uint32_t expanded=expandedMirrors[@(key)].unsignedIntValue;
        uint32_t projected=(policy&4)?blood_ios_mirror_children(bookHandle,key,children,expanded?expanded*5:5):0;
        BOOL disclosure=projected || (!outlineQuery && branch && (!labCopy || d[2]));
        BOOL reserve=disclosure;
        if(openBranches && !((const uint32_t *)openBranches.bytes)[i]){disclosure=NO;branch=NO;projected=0;}
        // Keep the task column during selection. Removing it can unwrap a
        // line and move every following bullet under the next touch.
        BOOL task=(policy&8)!=0;
        NSUInteger depth=key==rootKey?0:d[1]-(rootKey?1:0);
        CGFloat x=key==rootKey?12:start+MIN(levels,depth)*step;
        CGFloat bulletX=x;
        if(policy&2)x+=26;
        if(task)x+=26;
        uint32_t origin=snapshotMode || scribble?0:blood_ios_origin(key);
        UIButton *creator=[self creatorMark:key];
        CGFloat controlEnd=x;
        if(creator)x+=30;
        CGFloat w=MAX(1,width-x-(places>1?(reserve?100:58):disclosure||origin?(large?44:55):18));
        CGFloat h=44;
        NodeText *rowText=field;
        NSUInteger firstControl=lines.count;
        if (key==activeRow && !activeMirror) {
            h=[self layoutEditorAt:CGPointMake(x,y) width:w completed:!!d[3] muted:i<mutedUntil places:places];
            if(!field.text.length && !field.isFirstResponder && field.editable && !rootKey && scope[1]==1 && [local.name isEqual:@"Home.sqlite"]){
                UILabel *hint=[[UILabel alloc] initWithFrame:CGRectInset(field.frame,field.textContainerInset.left+field.textContainer.lineFragmentPadding,0)];
                hint.font=field.font;hint.textColor=DetailInk();hint.isAccessibilityElement=NO;
                hint.text=@"Start writing…";field.accessibilityHint=hint.text;
                [paper addSubview:hint];[lines addObject:hint];
            }
            field.alpha=roles && roles[i]==1 && key!=rootKey && !field.isFirstResponder?.72:1;
            if(retainedEditor && roles && roles[i]==4){
                UILabel *hint=[UILabel new];hint.numberOfLines=0;hint.textColor=DetailInk();
                hint.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
                hint.text=@"No longer matches. Hidden when you finish editing.";
                CGFloat size=ceil([hint sizeThatFits:CGSizeMake(width-x-18,CGFLOAT_MAX)].height);
                hint.frame=CGRectMake(x+9,y+h,width-x-18,size);[paper addSubview:hint];[lines addObject:hint];h+=size+8;
            }
        } else {
            NodeText *preview=[self readOnlyRow:i buffer:buf width:w title:key==rootKey muted:i<mutedUntil];
            if(!preview)break;
            rowText=preview;
            h=MAX(RowMinimum,ceil([preview sizeThatFits:CGSizeMake(w,CGFLOAT_MAX)].height));
            UIView *label=[[UIView alloc] initWithFrame:CGRectMake(x,y,w,h)];
            label.accessibilityIdentifier=@"outline-preview";
            label.tag=key; label.isAccessibilityElement=YES; label.accessibilityLabel=name;
            if(roles && roles[i]==1 && key!=rootKey){preview.alpha=.72;label.accessibilityHint=@"Parent of a search result";}
            if(policy&2)label.accessibilityHint=protection;
            if(d[3])label.accessibilityValue=@"Completed";
            label.accessibilityTraits=UIAccessibilityTraitButton|(preview.pageTitle?UIAccessibilityTraitHeader:0); preview.frame=label.bounds; [label addSubview:preview];
            [self configurePreview:preview inRow:label];
            [paper addSubview:label]; [lines addObject:label];
        }
        h+=[self mediaBelow:rowText key:key mirror:0 slot:0 at:CGPointMake(x,y+h) locked:(policy&2)!=0];
        if(guides)for(NSUInteger ancestor=0;ancestor<MIN(levels,depth);ancestor++){
            UIView *line=[[UIView alloc] initWithFrame:CGRectMake(start+step*ancestor-dotInset-.5,y,1,h)];
            line.accessibilityIdentifier=@"outline-guide";
            line.backgroundColor=[UIColor.labelColor colorWithAlphaComponent:UIAccessibilityDarkerSystemColorsEnabled()?.34:.12];
            line.userInteractionEnabled=NO;[paper addSubview:line];[lines addObject:line];
        }
        UIButton *dot=[UIButton buttonWithType:UIButtonTypeSystem];
        dot.preferredBehavioralStyle=UIBehavioralStylePad;
        uint32_t ordinal=snapshotMode?((const uint32_t *)ordinals.bytes)[i]:0;
        BOOL focused=focusState[0] && focusState[0]!=4 && (key==focusState[7] || ((policy&4) && blood_ios_mirror_source(bookHandle,key)==focusState[7]));
        if(ordinal && !focused){
            UIButtonConfiguration *style=UIButtonConfiguration.plainButtonConfiguration;
            style.attributedTitle=[[NSAttributedString alloc] initWithString:[NSString stringWithFormat:@"%u.",ordinal] attributes:@{NSFontAttributeName:[UIFont monospacedDigitSystemFontOfSize:MIN(19,body*.84) weight:UIFontWeightMedium]}];
            style.contentInsets=NSDirectionalEdgeInsetsMake(0,0,0,15-inkOffset);
            dot.configuration=style;
            dot.titleLabel.adjustsFontSizeToFitWidth=YES;
            dot.contentHorizontalAlignment=UIControlContentHorizontalAlignmentTrailing;
        }else{
            BOOL paragraph=snapshotMode&&blood_ios_kind(bookHandle,key)==3;
            NSString *symbol=focused?@"timer":paragraph?@"text.alignleft":(policy&4)?@"circle":@"circle.fill";
            UIImage *image=[UIImage systemImageNamed:symbol withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:focused?15:paragraph?12:DotSize weight:UIImageSymbolWeightSemibold]];
            UIImageView *icon=[[UIImageView alloc] initWithImage:image];
            icon.center=CGPointMake(22+inkOffset,RowMinimum/2);
            [dot addSubview:icon];
        }
        if(branch && d[2]){
            UIView *halo=[[UIView alloc] initWithFrame:CGRectMake(14+inkOffset,RowMinimum/2-8,16,16)];halo.layer.cornerRadius=8;
            halo.backgroundColor=[UIColor.labelColor colorWithAlphaComponent:.1];halo.userInteractionEnabled=NO;[dot insertSubview:halo atIndex:0];
        }
        CGFloat firstSize=rowText.pageTitle && !(day>=10000000 && day<100000000)?body*1.4:body;
        CGFloat firstLine=y+RowCenter(large?firstSize:body)-RowMinimum/2;
        dot.frame=CGRectMake(MAX(0,bulletX-dotInset-inkOffset-22),firstLine,44,RowMinimum); dot.tintColor=ordinal?DetailInk():dotInk;
        if(!ordinal && !(policy&4) && field.isFirstResponder && rowText!=field && !UIAccessibilityDarkerSystemColorsEnabled())dot.tintColor=[dotInk colorWithAlphaComponent:.45];
        if(!ordinal && !focused && i<mutedUntil)dot.alpha=.6;
        if(focused){
            dot.tintColor=AccentInk();
            dot.accessibilityValue=@"Focus session";
        }
        dot.hidden=key==rootKey;
        dot.tag=key;
        dot.accessibilityIdentifier=@"outline-dot";
        dot.accessibilityHint=snapshotMode?protection:@"Hold then release to select, or drag to move";
        dot.accessibilityLabel=ordinal?[NSString stringWithFormat:@"Open %u. %@",ordinal,name]:[@"Open " stringByAppendingString:name];
        if(roles && roles[i]==3){dot.tintColor=AccentInk();dot.accessibilityValue=@"Search result";}
        if(snapshotMode&&!local.locked){
            dot.menu=[UIMenu menuWithTitle:QuickAddPreview(name,56) children:@[[UIDeferredMenuElement elementWithUncachedProvider:^(void (^finish)(NSArray<UIMenuElement *> *)){
                finish([owner outlineActions:key]?:@[]);
            }]]];
            dot.accessibilityHint=protection?[protection stringByAppendingString:@". Hold for bullet actions."]:@"Hold for bullet actions.";
        }
        [dot addAction:[UIAction actionWithHandler:^(UIAction *a){[owner openBranch:key query:nil here:NO];}] forControlEvents:UIControlEventTouchUpInside];
        [paper addSubview:dot]; [lines addObject:dot];
        if(creator){
            creator.frame=CGRectMake(controlEnd+6,firstLine,30,RowMinimum);
            [paper addSubview:creator];[lines addObject:creator];
        }
        if(policy&2){
            UIButton *lock=[UIButton buttonWithType:UIButtonTypeSystem];
            lock.frame=CGRectMake(bulletX+1,firstLine,28,RowMinimum);lock.tintColor=UIColor.secondaryLabelColor;
            BOOL direct=!labCopy && !local.unsaved && blood_ios_lock_action(bookHandle,key)==2;
            lock.accessibilityLabel=direct?@"Unlock this branch":@"Why is this locked?";
            lock.accessibilityHint=protection;
            [lock setImage:[UIImage systemImageNamed:@"lock.fill" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:12]] forState:UIControlStateNormal];
            [lock addAction:[UIAction actionWithHandler:^(UIAction *a){
                if(direct)[owner confirmLock:key protect:NO];else [owner explainProtection:key];
            }] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:lock];[lines addObject:lock];
        }
        if(task && !selectedBranches){
            UIButton *box=[UIButton buttonWithType:UIButtonTypeSystem];
            box.frame=CGRectMake(controlEnd-31,firstLine,36,RowMinimum);
            if(i<mutedUntil)box.alpha=.65;
            box.contentHorizontalAlignment=UIControlContentHorizontalAlignmentTrailing;
            box.configuration=UIButtonConfiguration.plainButtonConfiguration;
            UIButtonConfiguration *checkStyle=box.configuration;
            checkStyle.contentInsets=NSDirectionalEdgeInsetsMake(0,0,0,6);box.configuration=checkStyle;
            [box setImage:[UIImage systemImageNamed:d[3]?@"checkmark.square.fill":@"square" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:18]] forState:UIControlStateNormal];
            box.tintColor=UIColor.secondaryLabelColor;
            box.accessibilityLabel=[(d[3]?@"Reopen ":@"Complete ") stringByAppendingString:name];
            box.accessibilityValue=d[3]?@"Completed":@"Not completed";
            box.enabled=[self canComplete:key] || [self pendingMove];
            if(!(policy&2) && [self pendingMove])box.accessibilityHint=@"Sync the move first";
            if(policy&2)box.accessibilityLabel=[@"Locked task: " stringByAppendingString:name];
            [box addAction:[UIAction actionWithHandler:^(UIAction *a){if(policy&2)[owner explainProtection:key];else [owner toggleRow:key operation:3];}] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:box];[lines addObject:box];
        }
        if(places>1){
            UIButton *mark=[UIButton buttonWithType:UIButtonTypeSystem];
            mark.frame=CGRectMake(width-(reserve?100:58),firstLine,48,RowMinimum);
            mark.tintColor=(policy&4)?AccentInk():DetailInk();
            NSString *count=[NSString stringWithFormat:@"%u places",places];
            mark.accessibilityLabel=[NSString stringWithFormat:@"%@ · %@",(policy&4)?@"Mirror":@"Source",count];
            mark.titleLabel.font=[UIFont systemFontOfSize:14];mark.titleLabel.adjustsFontSizeToFitWidth=YES;
            [mark setImage:[UIImage systemImageNamed:@"square.on.square" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:12]] forState:UIControlStateNormal];
            [mark setTitle:[NSString stringWithFormat:@" %u",places] forState:UIControlStateNormal];
            mark.accessibilityHint=@"Show all locations";
            [mark addAction:[UIAction actionWithHandler:^(UIAction *a){[owner showPlaces:key];}] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:mark];[lines addObject:mark];
        }
        if(disclosure){
            UIButton *fold=[UIButton buttonWithType:UIButtonTypeSystem];fold.tintColor=UIColor.secondaryLabelColor;
            fold.frame=CGRectMake(width-(large?44:51),firstLine,44,RowMinimum);fold.accessibilityLabel=[(d[2]?@"Expand ":@"Collapse ") stringByAppendingString:[dot.accessibilityLabel substringFromIndex:5]];
            BOOL closed=projected?!expanded:d[2];
            [fold setImage:[UIImage systemImageNamed:closed?@"chevron.right":@"chevron.up" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:10 weight:UIImageSymbolWeightRegular]] forState:UIControlStateNormal];
            if(projected){
                fold.accessibilityLabel=[(expanded?@"Hide mirror contents of ":@"Show mirror contents of ") stringByAppendingString:name];
                [fold addAction:[UIAction actionWithHandler:^(UIAction *a){
                    Editor *e=owner;if(!e||e->field.markedTextRange)return;
                    if(expanded && e->activeMirror==key){[e->field resignFirstResponder];[e visitRow:key];}
                    [e->heights removeObjectForKey:@(key)];
                    if(expanded)[e->expandedMirrors removeObjectForKey:@(key)];else e->expandedMirrors[@(key)]=@8;
                    [e rebuildRows];
                }] forControlEvents:UIControlEventTouchUpInside];
            }else if(labCopy){
                fold.accessibilityLabel=[@"View contents of " stringByAppendingString:name];
                [fold setImage:[UIImage systemImageNamed:@"chevron.right"] forState:UIControlStateNormal];
            }
            if(!projected)[fold addAction:[UIAction actionWithHandler:^(UIAction *a){Editor *e=owner;if(!e)return;if(e->labCopy)[e openBranch:key query:nil here:NO];else [e toggleRow:key operation:2];}] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:fold];[lines addObject:fold];
        }else if (origin) {
            UIButton *mark=[UIButton buttonWithType:UIButtonTypeSystem];
            mark.frame=CGRectMake(width-(large?44:52),firstLine,44,RowMinimum); mark.tintColor=UIColor.secondaryLabelColor;
            mark.accessibilityLabel=@[@"",@"Amp origin",@"YouTube origin",@"Spotify origin"][origin];
            if (origin==1) { [mark setTitle:@"Amp" forState:UIControlStateNormal]; mark.titleLabel.font=[UIFont boldSystemFontOfSize:12]; }
            else [mark setImage:[UIImage systemImageNamed:origin==2?@"play.rectangle.fill":@"music.note"] forState:UIControlStateNormal];
            [mark addAction:[UIAction actionWithHandler:^(UIAction *a){[owner sourceInfo:key];}] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:mark]; [lines addObject:mark];
        }
        if(depth>levels){
            UILabel *level=[[UILabel alloc] initWithFrame:CGRectMake(MAX(0,bulletX-85),firstLine,MIN(52,MAX(0,bulletX-33)),RowMinimum)];
            level.adjustsFontSizeToFitWidth=YES;
            level.text=[NSString stringWithFormat:@"↳ %lu",(unsigned long)depth]; level.textAlignment=NSTextAlignmentRight;
            level.font=[UIFont monospacedDigitSystemFontOfSize:12 weight:UIFontWeightMedium];level.textColor=UIColor.secondaryLabelColor;
            level.accessibilityLabel=[NSString stringWithFormat:@"Depth %u",d[1]];
            [paper addSubview:level]; [lines addObject:level];
        }
        if(selectedBranches && key!=rootKey){
            BOOL covered=i<selectedEnd && !pickedRoot;
            dot.hidden=YES;
            UIButton *range=[UIButton buttonWithType:UIButtonTypeCustom];
            range.frame=CGRectMake(6,y,width-12,h);range.layer.cornerRadius=10;
            range.tag=key;range.accessibilityIdentifier=@"outline-selection";
            range.accessibilityLabel=[NSString stringWithFormat:@"%@ %@",pickedRoot?@"Deselect":covered?@"Included with parent:":@"Select",QuickAddPreview(name,72)];
            if(d[3])range.accessibilityValue=@"Completed";
            UIImageView *check=[[UIImageView alloc] initWithImage:[UIImage systemImageNamed:pickedRoot?@"checkmark.circle.fill":covered?@"circle.fill":@"circle" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:covered?12:21]]];
            check.center=CGPointMake(CGRectGetMidX(dot.frame)-6,firstLine+RowMinimum/2-y);
            check.tintColor=covered?[AccentInk() colorWithAlphaComponent:.48]:pickedRoot?AccentInk():DetailInk();[range addSubview:check];
            if(i<selectedEnd){
                range.backgroundColor=[AccentInk() colorWithAlphaComponent:pickedRoot?.14:.06];
                range.accessibilityTraits|=UIAccessibilityTraitSelected;
                if(previousPick && CGRectGetMaxY(previousPick.frame)==y){
                    previousPick.layer.maskedCorners&=kCALayerMinXMinYCorner|kCALayerMaxXMinYCorner;
                    range.layer.maskedCorners=kCALayerMinXMaxYCorner|kCALayerMaxXMaxYCorner;
                }
                previousPick=range;
            }
            NSString *reason=covered?@"Deselect the parent to pick children separately.":nil;
            range.accessibilityHint=reason;
            [range addAction:[UIAction actionWithHandler:^(UIAction *a){
                Editor *e=owner;if(!e || !e->selectedBranches)return;
                if(!reason){[e toggleBranch:key];return;}
                if(e->selectionHint.hidden){
                    [e updateSelectionActions];
                    NSString *notes=e->selectionReason.text;
                    e->selectionReason.text=notes.length?[@"Deselect the parent first.\n" stringByAppendingString:notes]:@"Deselect the parent first.";
                    e->selectionReason.hidden=NO;
                }else e->selectionHint.text=reason;
                [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeWarning];
                UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,reason);
            }] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:range];[lines addObject:range];
        }else if (anchorKey && key!=rootKey) {
            UIButton *range=[UIButton buttonWithType:UIButtonTypeCustom];
            range.tag=key; range.accessibilityIdentifier=@"outline-range";
            range.frame=CGRectMake(10,y,width-20,h); range.layer.cornerRadius=10;
            range.accessibilityLabel=scribble?@"Select bullet":[NSString stringWithFormat:@"Select through %@",name];
            if (i>=span[0] && i<span[1]) { range.backgroundColor=[UIColor.systemBlueColor colorWithAlphaComponent:.25]; range.accessibilityTraits|=UIAccessibilityTraitSelected; }
            [range addAction:[UIAction actionWithHandler:^(UIAction *a){[owner selectThrough:key];}] forControlEvents:UIControlEventTouchUpInside];
            [paper addSubview:range]; [lines addObject:range];
        }
        // Track rendered occurrences, not source IDs: the same source may also
        // be visible as another mirror or as a child of the current mirror.
        if(rowText==field)lit=NSMakeRange(firstControl,lines.count-firstControl);
        if(projected && expanded){
            CGFloat top=y+h;
            BOOL truncated=(children[projected*5-1]&32)!=0;
            for(uint32_t j=0;j<projected+truncated;j++){
                BOOL more=j==projected;
                uint32_t target=more?key:children[j*5+1],flags=more?0:children[j*5+4];
                if(hideCompleted && !more && ((flags&8) || completed[children[j*5+2]]))continue;
                NSUInteger firstChildControl=lines.count;
                CGFloat left=bulletX+MIN(3,more?0:children[j*5+3])*step;
                UIButton *child=[UIButton buttonWithType:UIButtonTypeSystem];
                NSMutableArray<UIButton *> *controls=[NSMutableArray array];
                [child addAction:[UIAction actionWithHandler:^(UIAction *a){
                    Editor *e=owner;uint32_t at[4];if(!e)return;
                    if(more && expanded<256){
                        if(e->field.markedTextRange)return;
                        e->expandedMirrors[@(key)]=@(MIN(256,expanded+16));
                        [e rebuildRows];
                    }else if(more)[e openBranch:target query:nil here:NO];
                    else if(blood_ios_scope(e->bookHandle,target,at,4))[e openBranch:at[3] query:nil here:NO source:target places:0 backlinks:NO];
                }] forControlEvents:UIControlEventTouchUpInside];
                child.accessibilityHint=@"Open source page";
                CGFloat height=44;
                if(more){
                    [child setTitle:expanded<256?@"Show more":@"Open full outline ↗" forState:UIControlStateNormal];
                    if(expanded<256)child.accessibilityHint=@"Show more bullets here";
                    child.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
                }else{
                    uint32_t pos=children[j*5+2],number=((const uint32_t *)ordinals.bytes)[pos];
                    BOOL todo=(blood_ios_row_policy(bookHandle,target)&8)!=0;
                    BOOL done=completed[pos],locked=flags&16,paragraph=blood_ios_kind(bookHandle,target)==3;
                    UIButton *childCreator=[self creatorMark:target];
                    CGFloat inset=step+(todo?26:0)+(locked?26:0)+(childCreator?30:0),available=MAX(1,width-left-inset-12);
                    NodeText *childText=field;
                    if(activeMirror==key && mirrorSlot==j && activeRow==target){
                        height=[self layoutEditorAt:CGPointMake(left+inset,y+h) width:available completed:done muted:(flags&8)||i<mutedUntil places:0];
                        if(field.isFirstResponder){
                            UIView *fill=[[UIView alloc] initWithFrame:CGRectMake(left-3,y+h,width-left-5,height)];
                            fill.layer.cornerRadius=9;fill.userInteractionEnabled=NO;
                            fill.backgroundColor=[AccentInk() colorWithAlphaComponent:.09];
                            [paper insertSubview:fill belowSubview:field];[lines addObject:fill];
                        }
                    }else{
                        NodeText *text=[self readOnlyRow:pos buffer:buf width:available title:NO muted:(flags&8)||i<mutedUntil];
                        if(!text)continue;
                        childText=text;
                        height=MAX(RowMinimum,ceil([text sizeThatFits:CGSizeMake(available,CGFLOAT_MAX)].height));
                        UIView *label=[[UIView alloc] initWithFrame:CGRectMake(left+inset,y+h,available,height)];
                        label.tag=target;label.isAccessibilityElement=YES;label.accessibilityLabel=[self titleForKey:target]?:@"Untitled";
                        label.accessibilityTraits=UIAccessibilityTraitButton;
                        label.accessibilityHint=locked?@"Show why this is locked":@"Edit here and in all locations";
                        text.mirror=key;text.slot=j;text.frame=label.bounds;[label addSubview:text];
                        [self configurePreview:text inRow:label];
                        [paper addSubview:label];[lines addObject:label];
                    }
                    height+=[self mediaBelow:childText key:target mirror:key slot:j at:CGPointMake(left+inset,y+h+height) locked:locked];
                    if(guides)for(uint32_t level=0;level<MIN(3,children[j*5+3]);level++){
                        UIView *line=[[UIView alloc] initWithFrame:CGRectMake(bulletX+step*(level+1)-dotInset-.5,y+h,1,height)];
                        line.accessibilityIdentifier=@"outline-guide";
                        line.backgroundColor=[UIColor.labelColor colorWithAlphaComponent:UIAccessibilityDarkerSystemColorsEnabled()?.34:.12];
                        line.userInteractionEnabled=NO;[paper addSubview:line];[lines addObject:line];
                    }
                    CGFloat center=RowCenter(body);
                    if(childCreator){
                        childCreator.frame=CGRectMake(inset-24,center-RowMinimum/2,30,RowMinimum);
                        [controls addObject:childCreator];
                    }
                    if(number){
                        UILabel *label=[[UILabel alloc] initWithFrame:CGRectMake(-5,center-16,step+3,32)];
                        label.font=[UIFont monospacedDigitSystemFontOfSize:MIN(19,body*.84) weight:UIFontWeightMedium];
                        label.textAlignment=NSTextAlignmentCenter;label.adjustsFontSizeToFitWidth=YES;
                        label.text=[NSString stringWithFormat:@"%u.",number];label.textColor=DetailInk();[child addSubview:label];
                    }
                    for(int slot=0;slot<3;slot++){
                        if(slot==0?number:slot==1?!locked:!todo)continue;
                        NSString *symbol=slot==2?(done?@"checkmark.square.fill":@"square"):slot==1?@"lock.fill":(flags&3)==3?@"chevron.right":paragraph?@"text.alignleft":@"circle.fill";
                        UIImageView *icon=[[UIImageView alloc] initWithImage:[UIImage systemImageNamed:symbol withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:slot==2?21:slot?14:paragraph?12:DotSize]]];
                        icon.tintColor=slot?UIColor.secondaryLabelColor:dotInk;icon.center=CGPointMake(slot?step+11+(slot==2&&locked?26:0):step-dotInset,center);[child addSubview:icon];
                        if(!slot && field.isFirstResponder && childText!=field && !UIAccessibilityDarkerSystemColorsEnabled())icon.tintColor=[dotInk colorWithAlphaComponent:.45];
                        if(slot){
                            UIButton *action=[UIButton buttonWithType:UIButtonTypeCustom];
                            action.frame=CGRectMake(icon.center.x-(locked&&todo?13:18),center-RowMinimum/2,locked&&todo?26:36,RowMinimum);
                            action.enabled=locked || [self canComplete:target] || [self pendingMove];
                            if(!locked && [self pendingMove])action.accessibilityHint=@"Sync the move first";
                            action.accessibilityLabel=locked?@"Why is this locked?":[(done?@"Reopen in mirror: ":@"Complete in mirror: ") stringByAppendingString:[self titleForKey:target]?:@"Untitled"];
                            [action addAction:[UIAction actionWithHandler:^(UIAction *a){if(locked)[owner explainProtection:target];else [owner toggleRow:target operation:3];}] forControlEvents:UIControlEventTouchUpInside];
                            [controls addObject:action];
                        }
                    }
                    child.accessibilityLabel=[self titleForKey:target]?:@"Untitled";
                    child.accessibilityValue=done?@"Completed":todo?@"Not completed":nil;
                    if(locked)child.accessibilityHint=@"Open locked source page";
                    if(!number && ((flags&8)||done))child.alpha=.6;
                }
                child.frame=CGRectMake(left,y+h,more?width-left-12:step,height);
                [paper addSubview:child];[lines addObject:child];
                for(UIButton *action in controls){
                    action.frame=CGRectOffset(action.frame,left,y+h);[paper addSubview:action];[lines addObject:action];
                }
                if(!more && activeMirror==key && mirrorSlot==j && activeRow==target)lit=NSMakeRange(firstChildControl,lines.count-firstChildControl);
                h+=height;
            }
            if(guides)for(NSUInteger ancestor=0;ancestor<MIN(levels,depth);ancestor++){
                UIView *line=[[UIView alloc] initWithFrame:CGRectMake(start+step*ancestor-dotInset-.5,top,1,y+h-top)];
                line.accessibilityIdentifier=@"outline-guide";
                line.backgroundColor=[UIColor.labelColor colorWithAlphaComponent:UIAccessibilityDarkerSystemColorsEnabled()?.34:.12];
                line.userInteractionEnabled=NO;[paper addSubview:line];[lines addObject:line];
            }
            UIView *guide=[[UIView alloc] initWithFrame:CGRectMake(bulletX-dotInset-1,top,2,y+h-top)];
            guide.accessibilityIdentifier=@"outline-guide";
            guide.backgroundColor=[AccentInk() colorWithAlphaComponent:activeMirror==key && field.isFirstResponder?1:.5];guide.userInteractionEnabled=NO;
            [paper addSubview:guide];[lines addObject:guide];
        }
        // A completed non-task can be opened directly while its parent hides
        // it. There is no checkbox or bullet menu on a page title.
        if(key==rootKey && snapshotMode && d[3] && !task && !(policy&2) && [self canComplete:key]){
            UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
            config.title=@"Mark incomplete";config.baseForegroundColor=AccentInk();
            config.image=[UIImage systemImageNamed:@"arrow.uturn.backward.circle"];config.imagePadding=7;
            config.contentInsets=NSDirectionalEdgeInsetsMake(4,0,4,8);
            UIButton *reopen=[UIButton buttonWithConfiguration:config primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner toggleRow:key operation:3];}]];
            reopen.accessibilityHint=@"Reopens this page without changing its text.";
            CGSize size=[reopen sizeThatFits:CGSizeMake(width-32,CGFLOAT_MAX)];
            reopen.frame=CGRectMake(16,y+h,MIN(width-32,size.width),MAX(44,size.height));
            [paper addSubview:reopen];[lines addObject:reopen];h+=reopen.bounds.size.height;
        }
        if(key==rootKey && backlinkCount) {
            UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
            config.title=[NSString stringWithFormat:@"%u %@",backlinkCount,backlinkCount==1?@"backlink":@"backlinks"];
            config.image=[UIImage systemImageNamed:@"link" withConfiguration:[UIImageSymbolConfiguration configurationWithTextStyle:UIFontTextStyleFootnote]];
            config.imagePadding=6;config.baseForegroundColor=UIColor.secondaryLabelColor;
            config.contentInsets=NSDirectionalEdgeInsetsMake(0,8,0,8);
            UIButton *links=[UIButton buttonWithConfiguration:config primaryAction:[UIAction actionWithHandler:^(UIAction *a){[owner openBacklinks];}]];
            links.titleLabel.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
            CGSize size=[links sizeThatFits:CGSizeMake(width-24,CGFLOAT_MAX)];
            links.frame=CGRectMake(12,y+h,MIN(width-24,size.width),MAX(44,size.height));
            [paper addSubview:links];[lines addObject:links];h+=links.bounds.size.height;
        }
        if(key==rootKey)h+=8;
        if(key==reading)adjust=y-[self pinnedWeekHeight]-MAX(gap,1-h)-windowTop;
        else if(y+estimate<=windowTop+adjust)adjust+=h-estimate;
        heights[@(key)]=@(h); y+=h; i=d[2]?d[4]:i+1;
    }
    field.gutter.hidden=![field.text hasPrefix:@"> "];
    uint32_t anchor=appendAnchor,place=rootKey?3:2;
    field.hidden=!activeRow && (!day || outlineQuery);
    if(filterRecovery.count){
        UILabel *empty=[UILabel new];empty.font=ReadingFont();empty.textColor=DetailInk();empty.numberOfLines=0;
        empty.text=outlineQuery?(rootKey?@"No matches below this title.":@"No matches in Home."):@"Completed bullets are hidden.";
        CGFloat height=ceil([empty sizeThatFits:CGSizeMake(width-42,CGFLOAT_MAX)].height);
        empty.frame=CGRectMake(21,y+16,width-42,height);[paper addSubview:empty];[lines addObject:empty];y+=height+28;
        for(UIAction *action in filterRecovery){
            UIButtonConfiguration *style=action==filterRecovery.firstObject?UIButtonConfiguration.tintedButtonConfiguration:UIButtonConfiguration.plainButtonConfiguration;
            style.baseForegroundColor=AccentInk();style.titleLineBreakMode=NSLineBreakByWordWrapping;
            style.cornerStyle=UIButtonConfigurationCornerStyleLarge;
            UIButton *recover=[UIButton buttonWithConfiguration:style primaryAction:action];
            CGSize size=[recover sizeThatFits:CGSizeMake(width-42,CGFLOAT_MAX)];
            recover.frame=CGRectMake(21,y,MIN(width-42,ceil(size.width)),MAX(44,ceil(size.height)));
            [paper addSubview:recover];[lines addObject:recover];y+=recover.bounds.size.height+4;
        }
    }
    if(!activeRow && day && !outlineQuery){
        UIFont *font=ReadingFont();
        lit=NSMakeRange(lines.count,1);
        UIView *dot=[[UIView alloc] initWithFrame:CGRectMake(start-dotInset-DotSize/2,y+RowCenter(font.pointSize)-DotSize/2,DotSize,DotSize)];dot.layer.cornerRadius=DotSize/2;dot.backgroundColor=dotInk;
        [paper addSubview:dot];[lines addObject:dot];field.gutter.hidden=YES;
        y+=[self layoutEditorAt:CGPointMake(start,y) width:width-start-18 completed:NO muted:NO places:0];
        field.accessibilityLabel=emptyDay?@"First bullet":@"New bullet";
        field.accessibilityHint=nil;
        if(!field.text.length && !field.isFirstResponder){
            UILabel *hint=[[UILabel alloc] initWithFrame:CGRectInset(field.frame,field.textContainerInset.left+field.textContainer.lineFragmentPadding,0)];hint.font=font;
            hint.textColor=DetailInk();hint.isAccessibilityElement=NO;
            hint.text=day==[self calendarKey:NSDate.date]?@"What’s on your mind today?":@"Start writing…";
            field.accessibilityHint=hint.text;
            hint.numberOfLines=0;
            CGRect frame=hint.frame;
            CGFloat added=MAX(0,ceil([hint sizeThatFits:CGSizeMake(frame.size.width,CGFLOAT_MAX)].height)+2*RowPadding-frame.size.height);
            if(added){frame.size.height+=added;hint.frame=frame;y+=added;field.frame=CGRectMake(field.frame.origin.x,field.frame.origin.y,field.frame.size.width,frame.size.height);}
            [paper addSubview:hint];[lines addObject:hint];
        }
    }else if(!outlineQuery && !anchorKey && !local.locked && (!snapshotMode || anchor)){
        UIButton *add=[UIButton buttonWithType:UIButtonTypeSystem];add.frame=CGRectMake(start-dotInset-22,y,44,RowMinimum);
        [add setImage:[UIImage systemImageNamed:@"plus" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:TARGET_OS_MACCATALYST?15:12]] forState:UIControlStateNormal];
        add.tintColor=Palette(blood_ios_ink(0,true),blood_ios_ink(0,false));add.accessibilityLabel=anchor&&rootKey?@"Add child":@"Add bullet here";
        add.accessibilityIdentifier=@"outline-add";
        [add addAction:[UIAction actionWithHandler:^(UIAction *a){if(anchor)[owner insertAt:anchor place:place];else [owner addHere];}] forControlEvents:UIControlEventTouchUpInside];
        [paper addSubview:add];[lines addObject:add];y+=RowMinimum;
    }
    if(selectedBranches){
        weekStrip.userInteractionEnabled=NO;weekStrip.accessibilityElementsHidden=YES;
        for(UIView *line in lines)if(![line.accessibilityIdentifier isEqual:@"outline-selection"]){
            line.userInteractionEnabled=NO;line.isAccessibilityElement=NO;line.accessibilityElementsHidden=YES;
        }
    }
    if(local.locked)for(UIView *line in lines)line.userInteractionEnabled=NO;
    if(spotlight && field.isFirstResponder && !field.hidden && !anchorKey){
        field.alpha=1;
        CGFloat dim=UIAccessibilityDarkerSystemColorsEnabled()?.85:.3;
        for(NSUInteger n=0;n<lines.count;n++){
            NSString *role=lines[n].accessibilityIdentifier;
            if(NSLocationInRange(n,lit) || [role isEqual:@"outline-guide"] || [role isEqual:@"outline-add"])continue;
            lines[n].alpha*=dim;
        }
    }
    // Rows before the anchor were culled against the old offset. After a
    // large reflow, fill the corrected viewport once with the new heights.
    CGFloat oldTop=windowTop;
    CGFloat extent=y+(following ? (self.view.bounds.size.width>=768 ? pad : 2*pad) : 36);
    paper.contentSize=CGSizeMake(width,extent);
    if(adjust){windowTop=MAX(0,MIN(windowTop+adjust,extent-paper.bounds.size.height));paper.contentOffset=CGPointMake(0,windowTop);}
    if(weekStrip){[self positionWeek];[paper bringSubviewToFront:weekStrip];}
    layingOut=NO;
    if(reading && fabs(paper.contentOffset.y-oldTop)>220)[self rebuildRows];
}
- (NSString *)protectionReason:(uint32_t)key {
    uint32_t cause=blood_ios_lock_owner(bookHandle,key);
    if(!cause)return nil;
    if(key==cause)return @"This bullet is locked";
    NSString *name=scribble?@"Hidden note":QuickAddPreview([self titleForKey:cause],36);
    return [NSString stringWithFormat:blood_ios_lock_bridge(bookHandle,key)?@"Locked through a mirror in %@":@"Read-only · Locked by %@",name.length?name:@"Untitled"];
}
- (void)explainProtection:(uint32_t)key {
    NSString *reason=[self protectionReason:key];if(!reason)return;
    uint32_t cause=blood_ios_lock_bridge(bookHandle,key)?:blood_ios_lock_owner(bookHandle,key);
    if(key==activeRow)[self highlightRow];
    [self showReceipt:reason key:cause==rootKey?nil:@(cause)];
}
- (void)openInline:(UIGestureRecognizer *)tap {
    BOOL held=[tap isKindOfClass:UILongPressGestureRecognizer.class];
    if (field.markedTextRange || (held && tap.state!=UIGestureRecognizerStateBegan)) return;
    CGPoint point=[tap locationInView:tap.view];
    // Follow links from a preview without changing the active caret or raising the keyboard.
    NodeText *preview=tap.view.subviews.firstObject;
    for(UIView *v in preview.subviews)if([v isKindOfClass:LinkPencil.class] && [v pointInside:[tap locationInView:v] withEvent:nil]){
        LinkPencil *link=(LinkPencil *)v;
        if(!held && !snapshotMode && (link.tag==35||link.tag==36) && !link.destination.location){[self toggleLinked:(uint32_t)tap.view.tag];return;}
        if(!link.noteLink)continue;
        if(!held && link.task && point.x-CGRectGetMinX(link.frame)<link.currentImage.size.width+4){[self toggleLinked:link.linkedRow];return;}
        if(!held && link.linkedRow && link.linkedRow!=rootKey){[self openBranch:link.linkedRow query:nil here:NO];return;}
        NSRange range=link.destination;
        [self visitRow:(uint32_t)tap.view.tag mirror:preview.mirror slot:preview.slot];
        [self showPlugin:range];return;
    }
    if(held)return;
    uint32_t key=(uint32_t)tap.view.tag;
    NSRange tag=[self tokenIn:preview at:[tap locationInView:preview]];
    tappingRow=YES;
    [self visitRow:key mirror:preview.mirror slot:preview.slot];
    tappingRow=NO;
    if(activeRow!=key || activeMirror!=preview.mirror)return;
    if(tag.length && [field.text isEqual:preview.text]){[self showPlugin:tag];return;}
    if(!field.editable){[self explainProtection:key];return;}
    [field becomeFirstResponder]; [field layoutIfNeeded];
    for (LinkPencil *chip in chips) if (!chip.hidden && chip.tag>=30 && CGRectContainsPoint(chip.frame,point)) { [self chooseToken:chip]; return; }
    UITextPosition *pos=[field closestPositionToPoint:point];
    if (pos) field.selectedTextRange=[field textRangeFromPosition:pos toPosition:pos];
    [self revealCaret];
}
- (void)storeRow {
    if (!bookHandle || switching || field.markedTextRange || [storedText isEqual:field.text]) return;
    if(!activeRow && (emptyDay || rootKey)){
        if(![self pendingDayText])return;
        uint32_t day=emptyDay?:blood_ios_day_key(bookHandle,rootKey);
        if(!day)return;
        uint32_t entry=[self appendText:field.text destination:TodayDestination+day staged:NO];
        if(!entry){[self showReceipt:@"Couldn’t add this day. Copy your text before leaving." key:nil];return;}
        // Bind the live text view in place. Replacing its text here interrupts
        // keyboard composition and can move the caret during the first word.
        rootKey=blood_ios_day(bookHandle,day,0);emptyDay=redoDay=0;activeRow=entry;
        storedText=field.text.copy;beforeText=field.selectedRange;
        if(typingKind==1)blood_ios_continue_day(bookHandle,entry,(uint32_t)(uint64_t)(CACurrentMediaTime()*1000));
        typingKind=0;
        [self saveOutline];[self indexRows];[self rebuildRows];return;
    }
    if(receiptAction==RemovedAttachment || receiptAction==Attached || receiptAction==StyleChanged)[self clearReceipt];
    NSData *data=[field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSRange r=field.selectedRange;
    if(!attachmentAction && ([storedText containsString:@"](files/"] || [storedText containsString:@"](images/"])){
        NSData *source=[storedText dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint16_t repaired[16384];
        uint32_t result=blood_ios_protect(source.bytes,storedText.length,data.bytes?:source.bytes,data.length/2,beforeText.location,NSMaxRange(beforeText),repaired,16384);
        if(result!=1){
            NSString *safe=result?[[NSString alloc] initWithCharacters:repaired length:result-2]:storedText;
            switching=YES;field.text=safe;field.selectedRange=result?r:beforeText;switching=NO;
            typingKind=0;
            if(!result || [storedText isEqual:safe]){
                [self showReceipt:@"Tap the attachment to remove it" key:nil];return;
            }
            data=[safe dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        }
    }
    uint32_t pos[4]={beforeText.location,NSMaxRange(beforeText),r.location,NSMaxRange(r)};
    uint16_t blank=0;
    uint32_t kind=typingKind; typingKind=0;
    // The instance owns the caret. Only the canonical row owns saved text.
    uint32_t target=snapshotMode?(blood_ios_mirror_source(bookHandle,activeRow)?:activeRow):activeRow;
    uint32_t updated=kind?blood_ios_typing(bookHandle,target,kind,(uint32_t)(uint64_t)(CACurrentMediaTime()*1000),data.bytes?:&blank,data.length/2,pos,4):blood_ios_edit(bookHandle,target,0,data.bytes?:&blank,data.length/2,pos,4);
    if (!updated) {
        switching=YES; field.text=storedText; switching=NO;
        uint32_t calendar=blood_ios_day_key(bookHandle,activeRow);
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,calendar && (calendar<10000000 || calendar>=100000000)?@"Daily groups need a name and can’t be tasks.":@"Edit exceeds the note limit");
        return;
    }
    storedText=field.text.copy; beforeText=r;
#if TARGET_OS_SIMULATOR
    if(sharedMenu && local.lab && !local.lab[@"attempt"]){
        BOOL pending=[local.lab[@"steps"] count]>0;
        LabRecord(local,bookHandle,0,nil);
        if(pending!=([local.lab[@"steps"] count]>0)) [self updatePendingEdits];
    }
#endif
    if(local){[local save:bookHandle row:target text:storedText]; [self updateStatus];}
}
- (BOOL)setMarker:(uint32_t)action {
    if(!snapshotMode || activeMirror || labCopy || local.locked || local.unsaved || field.markedTextRange || ![field.text isEqual:storedText])return NO;
    NSRange r=field.selectedRange;
    uint32_t pos[4]={r.location,NSMaxRange(r),0,0};
    if(!blood_ios_marker(bookHandle,activeRow,action,pos,4))return NO;
    [self clearReceipt];[self saveOutline];
    [self loadRow:activeRow selection:NSMakeRange(pos[2],pos[3]-pos[2])];
    [self showActiveRow];[self revealCaret];
    return YES;
}
- (uint32_t)nestingRoot {
    if(!activeMirror)return rootKey;
    // A mirror higher on this exact path is the nearest page boundary.
    // Using the visible zoom root instead could lift a child out of its source.
    const uint32_t *path=mirrorPath.bytes;
    for(NSUInteger i=mirrorPath.length/4;i>0;i--){
        uint32_t source=blood_ios_mirror_source(bookHandle,path[i-1]);
        if(source)return source;
    }
    return blood_ios_mirror_source(bookHandle,activeMirror);
}
- (uint32_t)availableHistory {
    if(!bookHandle)return 0;
    uint32_t flags=blood_ios_history(bookHandle);
    return emptyDay?blood_ios_week_history(bookHandle)|(emptyDay==redoDay?flags&2:0):flags;
}
- (void)change:(uint32_t)op {
    if(!activeRow && (op!=9 && op!=10))return;
    if(emptyDay && ((op!=9 && op!=10) || !([self availableHistory]&(1<<(op-9)))))return;
    if(receipt && (op==9||op==10))[self clearReceipt];
    if (!bookHandle || field.markedTextRange || switching) return;
    [self storeRow];
    if([self pendingDayText])return;
    BOOL weekChange=(op==9 || op==10) && (blood_ios_week_history(bookHandle)&(1<<(op-9)));
    BOOL restoringMove=op==10 && snapshotMode && blood_ios_redoes_move(bookHandle);
    BOOL localHistory=snapshotMode&&!labCopy&&(op==9||op==10)&&!blood_ios_join_history(bookHandle,op);
    uint32_t removedBefore=localHistory?blood_ios_trash_count(bookHandle):0;
    uint32_t routeDay=emptyDay?:((op==9||op==10) && rootKey && !(disabledPlugins&DailyOff)?blood_ios_day_key(bookHandle,rootKey):0);
#if TARGET_OS_SIMULATOR
    BOOL frozenSwaps=NO;
    if(sharedMenu && (op==9 || op==10))for(NSDictionary *step in local.lab[@"frozen"][@"commands"])if(step[@"before"]){frozenSwaps=YES;break;}
    BOOL redoSwap=op==10 && frozenSwaps && blood_ios_redoes_move(bookHandle);
    if(op==10 && sharedMenu && local.lab[@"attempt"] && !local.lab[@"frozen"][@"commands"] && (blood_ios_redoes_move(bookHandle) || [local.lab[@"redoInserts"] count])){
        [self showReceipt:@"Finish syncing text before Redo" key:nil];return;
    }
#endif
    BOOL nesting=op==4 || op==5;
    // A visually adjacent match is not necessarily the previous sibling.
    if(outlineQuery && (nesting || op==8 || op==2)){
        [self showReceipt:@"Clear search to change neighboring bullets" key:nil];return;
    }
    if(hideCompleted && (op==8 || op==4)){
        // Backspace and indent must not target an invisible predecessor.
        uint32_t row[4];
        if(activeMirror || !blood_ios_scope(bookHandle,activeRow,row,4))return;
        uint16_t blank=0; NSUInteger n=rowIndex.length/16;
        NSMutableData *all=[NSMutableData dataWithLength:n*4];
        if(blood_ios_project(bookHandle,rootKey,&blank,0,0,all.mutableBytes,n)!=n)return;
        const uint32_t *normal=all.bytes,*visible=projection.bytes;
        if(!visible || !visible[row[0]])return;
        for(uint32_t i=row[0];i>scope[0];){
            if(!normal[--i])continue;
            if(!visible[i]){[self showReceipt:@"Show completed to edit across hidden bullets" key:nil];return;}
            break;
        }
    }
    if(activeMirror && op!=9 && op!=10){
        const uint32_t *path=mirrorPath.bytes;
        // A nested mirror's heading is not a sibling of the shared text.
        // Never insert next to it in the original's unrelated parent.
        if((!nesting && op!=7 && op!=8) || !mirrorPath.length || path[mirrorPath.length/4-1]!=activeRow || (op==7 && mirrorSlot>=128)){
            [self showReceipt:@"Open the source to change the outline" key:@(activeRow)];
            return;
        }
    }
    NSRange r=field.selectedRange;
    if(!activeMirror && rootKey && activeRow==rootKey){
        if(op==8||op==2||op==4||op==5)return;
        if(op==1 || (snapshotMode&&op==7))r=NSMakeRange(field.text.length,0);
        if(op==1||op==7)op=12;
    }else if(!activeMirror && rootKey && op==5){
        uint32_t row[4];if(!blood_ios_scope(bookHandle,activeRow,row,4)||row[3]==rootKey)return;
    }
    uint32_t pos[4]={r.location,NSMaxRange(r),0,0}; uint16_t blank=0;
    uint32_t key;
    NSDictionary *step=nil;
    if(snapshotMode && (nesting || op==7 || op==12 || op==8)){
        if(local.locked || local.unsaved || !field.editable)return;
        if(labCopy){
            if(nesting && !activeMirror)step=[self labNest:activeRow operation:op];
            if(!step && (op!=7 || activeMirror || outlineQuery || ![self canQueueStructure])){
                if(op==7 || op==12)[self showReceipt:@"Can’t split here. Open an editable bullet or review sync." key:nil];
                if(nesting)[self showReceipt:[self pendingMove]?@"Sync before another move":op==5?@"Can’t outdent this branch here":@"Can’t indent this branch here" key:nil];
                return;
            }
        }
        // Restoring a staging book would lose the split seam and creation
        // provenance. Use the live history and a retryable full checkpoint.
        if(nesting)key=blood_ios_nest(bookHandle,activeRow,[self nestingRoot],op,true,pos,4);
        else if(op==8)key=blood_ios_erase_start(bookHandle,activeRow,rootKey,0,pos,4);
        else{
            NSString *identity=NSUUID.UUID.UUIDString.lowercaseString;
            NSData *uuid=[identity dataUsingEncoding:NSUTF8StringEncoding];
            uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
            if(labCopy){
                NSString *source=PhysicalID(bookHandle,activeRow);
                if(!source || r.location>field.text.length || ![field.text isEqual:storedText])return;
                step=@{@"kind":@"split",@"sourceId":source,@"id":identity,@"createdAt":@(stamp),
                       @"leftText":[field.text substringToIndex:r.location],@"text":[field.text substringFromIndex:r.location]};
            }
            key=blood_ios_return(bookHandle,activeRow,labCopy?13:op,uuid.bytes,uuid.length,stamp,pos,4);
            uint32_t inserted[4];
            if(labCopy && key && blood_ios_scope(bookHandle,key,inserted,4) && inserted[3]==activeRow){
                NSMutableDictionary *child=step.mutableCopy;
                child[@"firstChild"]=@YES;
                step=child;
            }
        }
        [self clearReceipt];
        if(!key){
            BOOL mirror=blood_ios_mirror_source(bookHandle,activeRow)!=0;
            NSString *message=mirror?@"Open the source to edit the outline":op==8?(field.text.length?@"Can’t join these bullets":@"Can’t remove this bullet"):@"Can’t split this bullet here";
            if(nesting&&!mirror)message=op==4?@"Can’t indent this branch here":@"Can’t outdent this branch here";
            [self showReceipt:message key:nil];
            [self revealCaret];
        }
    }else key=blood_ios_edit(bookHandle,activeRow,op,&blank,0,pos,4);
    if (!key) { if(op==7||op==8) [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeWarning]; return; }
#if TARGET_OS_SIMULATOR
    if(sharedMenu && local.lab && !local.lab[@"attempt"]){
        LabRecord(local,bookHandle,step?0:op,step);
        [self updatePendingEdits];
    }else if(frozenSwaps && (redoSwap || (op==9 && blood_ios_redoes_move(bookHandle)))){
        // Keep a newer Undo separate from the exact payload awaiting a reply.
        NSMutableDictionary *journal=local.lab.mutableCopy;
        NSInteger undone=[journal[@"undoneSwaps"] integerValue];
        journal[@"undoneSwaps"]=@(MAX(0,undone+(redoSwap?-1:1)));local.lab=journal;
    }
#endif
    [self saveOutline];
    [self forgetRemovedRows];
    if(snapshotMode&&!labCopy&&(op==9||op==10))[self readBookmarks];
    if(weekChange){[self refreshCalendarGrouping];return;}
    uint32_t priorScope[4];
    // A date route outlives its first insertion. The engine's prior focus
    // can be the enclosing week, which must never receive the next word.
    if(routeDay>=10000000 && routeDay<100000000){
        rootKey=blood_ios_day(bookHandle,routeDay,0);
        if(!rootKey){
            redoDay=op==9?routeDay:0;
            [self beginDayEntry:routeDay focus:YES];
            return;
        }
        emptyDay=redoDay=0;
        if(op==9 && key==rootKey && blood_ios_index(bookHandle,&priorScope[0],0)<rowIndex.length/16){
            [self beginDayEntry:routeDay focus:YES];
            return;
        }
    }
    if((op==9 || op==10) && rootKey && trail.count && !blood_ios_scope(bookHandle,rootKey,priorScope,4)){
        uint32_t day=[trail.lastObject[@"day"] unsignedIntValue];
        rootKey=[trail.lastObject[@"root"] unsignedIntValue];[trail removeLastObject];
        if(day && !(rootKey=blood_ios_day(bookHandle,day,0))){[self beginDayEntry:day focus:NO];return;}
    }
    // Never swap the Redo button for formatting controls under the finger.
    if(op==9 && snapshotMode)restoringMove=blood_ios_redoes_move(bookHandle);
    NSRange selection=(op==9||op==10)&&!restoringMove?NSMakeRange(pos[3],0):NSMakeRange(pos[2],pos[3]-pos[2]);
    if(snapshotMode && key==blood_ios_mirror_source(bookHandle,activeRow))key=activeRow;
    if(activeMirror && key!=activeRow){
        // Return may create a sibling or the first child. Undo may remove
        // the active row itself. Never select by shared content ID alone.
        NSMutableData *path=mirrorPath.mutableCopy;
        NSUInteger parent=path.length-4;
        [path replaceBytesInRange:NSMakeRange(parent,4) withBytes:&key];
        if(!blood_ios_mirror_slot(bookHandle,activeMirror,path.bytes,path.length/4,0,256)){
            if(parent && ((const uint32_t *)mirrorPath.bytes)[parent/4-1]==key)path.length=parent;
            else {path=mirrorPath.mutableCopy;[path appendBytes:&key length:4];}
        }
        mirrorPath=path;
    }else if(activeMirror && (nesting || op==9 || op==10) && !blood_ios_mirror_slot(bookHandle,activeMirror,mirrorPath.bytes,mirrorPath.length/4,0,256)){
        // Indent adds one physical parent, outdent removes one. Revalidate
        // both paths rather than switching to a different occurrence on Undo.
        NSMutableData *path=mirrorPath.mutableCopy;
        uint32_t branch[4];
        if(path.length>=4 && blood_ios_scope(bookHandle,key,branch,4)){
            [path replaceBytesInRange:NSMakeRange(path.length-4,0) withBytes:&branch[3] length:4];
            if(blood_ios_mirror_slot(bookHandle,activeMirror,path.bytes,path.length/4,0,256))mirrorPath=path;
            else if(path.length>=12 && !blood_ios_mirror_source(bookHandle,((const uint32_t *)path.bytes)[path.length/4-3])){
                [path replaceBytesInRange:NSMakeRange(path.length-12,8) withBytes:NULL length:0];
                mirrorPath=path;
            }
        }
    }
    if((op==9 || op==10) && snapshotMode)[self loadPaste:key selection:selection undone:op==9];
    else [self loadRow:key selection:selection];
    if(op==1||op==7||op==12) [field becomeFirstResponder];
    [self revealCaret];
    if(nesting)[self highlightRow];
    if(localHistory && !local.unsaved){
        uint32_t removedAfter=blood_ios_trash_count(bookHandle);
        if(removedAfter==removedBefore)return;
        BOOL toTrash=removedAfter>removedBefore;
        uint32_t count=toTrash?removedAfter-removedBefore:removedBefore-removedAfter;
        NSString *size=[NSString stringWithFormat:@"%u %@",count,count==1?@"bullet":@"bullets"];
        if(toTrash)[self showReceipt:[size stringByAppendingString:op==9?@" back in Trash":@" moved to Trash"] key:nil action:op==9?ReturnedToTrash:Deleted];
        else [self showReceipt:[@"Restored " stringByAppendingString:size] key:op==10?@(key):nil action:op==10?Restored:ViewNotice];
    }
}
- (void)forgetRemovedRows {
    // Removing a new bullet frees its transport slot. A subsequent new bullet
    // may occupy it with a different UUID, so forget every host reference.
    uint32_t dummy=0;
    if(snapshotMode&&blood_ios_index(bookHandle,&dummy,0)<rowIndex.length/16){
        const uint32_t *old=rowIndex.bytes;
        for(NSUInteger i=0;i<rowIndex.length/16;i++){
            uint32_t removed=old[4*i];if(blood_ios_upgrade_key(bookHandle,removed))continue;
            NSNumber *gone=@(removed);
            [expandedMirrors removeObjectForKey:gone];
            [stars removeObject:gone];[recent removeObject:gone];[heights removeObjectForKey:gone];
            if(focusState[7]==removed && !reflection.length)[self tick:6];
            NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
            for(NSString *suffix in @[@".recent",@".mirrorRecent"]){
                NSString *moves=[local.name stringByAppendingString:suffix];
                NSMutableArray *places=[[prefs arrayForKey:moves] mutableCopy];[places removeObject:gone];
                [prefs setObject:places forKey:moves];
            }
            NSMutableArray *legacy=[[prefs arrayForKey:[local.name stringByAppendingString:@".stars"]] mutableCopy];
            [legacy removeObject:gone];[prefs setObject:legacy forKey:[local.name stringByAppendingString:@".stars"]];
            [prefs setObject:recent forKey:[local.name stringByAppendingString:@".visits"]];
            // A removed search result or insertion can invalidate selection,
            // but the page we came from is still a valid Back destination.
            for(NSInteger j=(NSInteger)trail.count-1;j>=0;j--){
                NSDictionary *entry=trail[j];
                if([entry[@"root"] isEqual:gone]){[trail removeObjectAtIndex:j];continue;}
                NSMutableDictionary *frame=entry.mutableCopy;
                for(NSString *part in @[@"row",@"mirror",@"result",@"source",@"places"])if([frame[part] isEqual:gone])frame[part]=@0;
                if([entry[@"row"] isEqual:gone] || [entry[@"mirror"] isEqual:gone]){frame[@"mirror"]=@0;frame[@"path"]=NSData.data;}
                trail[j]=frame;
            }
        }
    }
}
- (void)visitRow:(uint32_t)target {
    [self visitRow:target mirror:0 slot:0];
}
- (void)visitRow:(uint32_t)target mirror:(uint32_t)mirror slot:(uint32_t)slot {
    if (field.markedTextRange) return;
    uint32_t keys[256];
    uint32_t size=mirror?blood_ios_mirror_path(bookHandle,mirror,slot,target,keys,256):0;
    if(mirror && !size){[self openBranch:target query:nil here:NO];return;}
    [self storeRow];
    blood_ios_break_run(bookHandle);
    mirrorPath=size?[NSData dataWithBytes:keys length:size*4]:nil;
    activeMirror=mirror;mirrorSlot=slot;
    [self loadRow:target selection:NSMakeRange(0,0)];
}
- (void)leaveZoomIfOutside:(uint32_t)target {
    if(!rootKey || [visibleKeys containsObject:@(target)])return;
    uint32_t row[4];
    if(blood_ios_scope(bookHandle,target,row,4) && (row[0]<scope[0]||row[0]>=scope[1])){rootKey=0;outlineQuery=nil;[self indexRows];}
}
- (void)loadRow:(uint32_t)target selection:(NSRange)selection {
    if(emptyDay || [self pendingDayText])return;
    if(target!=returningRow)returningRow=0;
    [self indexRowsKeeping:activeMirror?:target];
    if(activeMirror){
        uint32_t slot=blood_ios_mirror_slot(bookHandle,activeMirror,mirrorPath.bytes,mirrorPath.length/4,0,256);
        const uint32_t *keys=mirrorPath.bytes;
        uint32_t last=slot?keys[mirrorPath.length/4-1]:0;
        uint32_t limit=expandedMirrors[@(activeMirror)].unsignedIntValue;
        if(slot && limit && [visibleKeys containsObject:@(activeMirror)] && (blood_ios_mirror_source(bookHandle,last)?:last)==target){
            if(slot>limit)expandedMirrors[@(activeMirror)]=@(slot);
            mirrorSlot=slot-1;
        }
        else {activeMirror=0;mirrorPath=nil;}
    }
    if(!activeMirror)[self leaveZoomIfOutside:target];
    if(projection && !activeMirror && ![visibleKeys containsObject:@(target)]){
        target=visibleKeys.firstObject.unsignedIntValue;selection=NSMakeRange(0,0);
    }
    if(!target && !visibleKeys.count){
        switching=YES;[field resignFirstResponder];activeRow=activeMirror=0;mirrorPath=nil;
        field.editable=NO;storedText=field.text=@"";beforeText=NSMakeRange(0,0);
        switching=NO;[self rebuildRows];return;
    }
    const uint32_t *idx=rowIndex.bytes;
    NSMutableData *buf = [NSMutableData dataWithLength:2*maxUnits];
    NSString *next = nil;
    uint32_t foldedEnd=0, foldedKey=0;
    for (uint32_t i=0;i<rowIndex.length/16;i++) {
        uint32_t data[5],key=idx[4*i];
        if (!activeMirror && key==target && i<foldedEnd) { [self loadRow:foldedKey selection:NSMakeRange(0,0)]; return; }
        if (!projection && i>=scope[0] && i<scope[1] && key!=rootKey && i>=foldedEnd && idx[4*i+2]) { foldedEnd=idx[4*i+3]; foldedKey=key; }
        if (key!=target) continue;
        if (blood_ios_row(bookHandle,i,false,buf.mutableBytes,maxUnits,data,5))
            next = [[NSString alloc] initWithCharacters:buf.bytes length:data[0]];
        break;
    }
    if (!next) return;
    [motion invalidate]; motion = nil; moving = nil; lastSource = lastStyles = nil;
    [foldTimer invalidate]; previous = raw = 0;
    switching=YES;
    activeRow = target;
    BOOL writable=!local.locked && (!snapshotMode || !(blood_ios_row_policy(bookHandle,target)&2));
    if(!writable)[field resignFirstResponder];
    field.editable=writable;
    [field.undoManager removeAllActions];
    // The same first responder edits every bullet. QuickType otherwise
    // keeps suggesting completions for the previous row after a jump.
    id<UITextInputDelegate> input=field.isFirstResponder?field.inputDelegate:nil;
    [input textWillChange:field];
    storedText=next; field.text = next;
    if(NSMaxRange(selection)>next.length)selection=NSMakeRange(next.length,0);
    beforeText=selection; field.selectedRange = selection;
    [input textDidChange:field];
    field.contentOffset = CGPointZero;
    switching=NO;
    // Eligibility depends on the branch, not the caret. Avoid scanning a
    // subtree in refresh(), which runs on every keystroke and selection drag.
    if(snapshotMode && !labCopy){
        uint32_t pos[4]={0};
        uint32_t boundary=[self nestingRoot];
        ((UIButton *)bar.arrangedSubviews[9]).enabled=!outlineQuery && writable && blood_ios_nest(bookHandle,target,boundary,5,false,pos,4);
        ((UIButton *)bar.arrangedSubviews[10]).enabled=!outlineQuery && writable && blood_ios_nest(bookHandle,target,boundary,4,false,pos,4);
    }
    [self rebuildRows];
    [self refresh];
    [self rebuildRows];
    [self alignSpotlight];
    if (writable && !next.length && !selectedBranches) [field becomeFirstResponder];
}
- (void)offerPlayer {
    NSURL *url = playerURL;
    if (!url || field.markedTextRange || scribble || (disabledPlugins&EmbedsOff)) return;
    uint32_t key=activeRow;
    [field resignFirstResponder];
    NSString *provider = PlayerName(url);
    if (!provider) return;
    BOOL external = [provider isEqualToString:@"X"];
    NSString *title = [NSString stringWithFormat:external ? @"Open on %@?" : @"Load %@ player?",provider];
    UIAlertController *ask = [UIAlertController alertControllerWithTitle:title message:[NSString stringWithFormat:@"%@ can see your IP address and may use cookies. We’ll ask again next time.",provider] preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:external?@"Open X":@"Load once" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
        if (self->activeRow!=key || self->scribble || (self->disabledPlugins&EmbedsOff) || ![self->playerURL isEqual:url]) return;
        if (external) { [UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil]; return; }
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        config.allowsInlineMediaPlayback = YES;
        WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectZero configuration:config];
        UIViewController *vc = [UIViewController new];
        vc.title = provider;
        vc.view = web;
        __weak UIViewController *panel = vc;
        vc.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose primaryAction:[UIAction actionWithHandler:^(UIAction *a){[panel dismissViewControllerAnimated:YES completion:nil];}]];
        UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:vc];
        nav.sheetPresentationController.detents = @[UISheetPresentationControllerDetent.mediumDetent,UISheetPresentationControllerDetent.largeDetent];
        [self presentViewController:nav animated:YES completion:nil];
        [web loadRequest:[NSURLRequest requestWithURL:url]];
    }]];
    [self presentViewController:ask animated:YES completion:nil];
}
// Revealing the Markdown on tap one can move a different word under tap two.
// Ask the native tokenizer before layout changes, leaving the system gesture intact.
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g shouldReceiveTouch:(UITouch *)touch {
    if(g==backGesture)return !anchorKey && !field.markedTextRange && [touch locationInView:self.view].x<=22;
    if(g==rowSwipe){
        if(g.numberOfTouches)return NO;
        CGFloat x=[touch locationInView:self.view].x;
        if(x<24 || x>self.view.bounds.size.width-24 || mask || field.markedTextRange || ![self canSelectBranches])return NO;
        UIView *v=touch.view;
        while(v && v.superview!=paper){
            if([v isKindOfClass:LinkPencil.class] || [v isKindOfClass:UIControl.class])return NO;
            v=v.superview;
        }
        if(!v)return NO;
        NSString *role=v.accessibilityIdentifier;
        if(selectedBranches){
            if(![role isEqual:@"outline-selection"])return NO;
            if(v.accessibilityTraits&UIAccessibilityTraitSelected){
                const uint32_t *roots=selectedBranches.bytes;
                NSUInteger i=0;
                while(i<selectedBranches.length/4 && roots[i]!=v.tag)i++;
                if(i==selectedBranches.length/4)return NO; // Included with its parent.
            }
        }else if(v==field){
            if(activeMirror || (field.isFirstResponder && field.selectedRange.length) || [self tokenIn:field at:[touch locationInView:field]].length)return NO;
        }else if([role isEqual:@"outline-preview"]){
            NodeText *text=(NodeText *)v.subviews.firstObject;
            if([self tokenIn:text at:[touch locationInView:text]].length)return NO;
            for(UIView *chip in text.subviews)if([chip isKindOfClass:LinkPencil.class] && CGRectContainsPoint(chip.frame,[touch locationInView:text]))return NO;
        }else if(![role isEqual:@"outline-dot"])return NO;
        swipeKey=v==field?activeRow:(uint32_t)v.tag;
        if([role isEqual:@"outline-dot"]){
            if(swipeKey==activeRow && !activeMirror)v=field;
            else for(UIView *line in lines)if(line.tag==swipeKey && [line.accessibilityIdentifier isEqual:@"outline-preview"]){v=line;break;}
        }
        swipeSelection=selectedBranches;swipeArmed=NO;
        swipeTarget=v;swipeStart=NSProcessInfo.processInfo.systemUptime;
        swipeOrigin=[touch locationInView:self.view];
        return swipeKey && swipeKey!=rootKey;
    }
    if(g==pickup){
        if(field.markedTextRange)return NO;
        UIView *v=touch.view;
        while(v && v!=paper){
            if([v.accessibilityIdentifier isEqual:@"outline-dot"] || ([v.accessibilityIdentifier isEqual:@"outline-range"] && (v.accessibilityTraits&UIAccessibilityTraitSelected))){picked=(uint32_t)v.tag;return YES;}
            v=v.superview;
        }
        return NO;
    }
    secondTap = touch.tapCount == 2;
    if (field.markedTextRange) return NO;
    for (LinkPencil *chip in chips) if ([touch.view isDescendantOfView:chip]) return NO;
    if (touch.tapCount == 1) {
        tappedWord = NSMakeRange(0,0);
        CGPoint point = [touch locationInView:field];
        UITextPosition *p = [field closestPositionToPoint:point];
        UITextRange *word = p ? [field.tokenizer rangeEnclosingPosition:p withGranularity:UITextGranularityWord inDirection:UITextStorageDirectionForward] : nil;
        if (word && CGRectContainsPoint([field firstRectForRange:word],point)) {
            tappedWord = NSMakeRange([field offsetFromPosition:field.beginningOfDocument toPosition:word.start], [field offsetFromPosition:word.start toPosition:word.end]);
        }
    }
    return YES;
}
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)other { return g!=pickup && other!=pickup && g!=rowSwipe && other!=rowSwipe; }
- (void)restoreWord:(UITapGestureRecognizer *)gesture {
    dispatch_async(dispatch_get_main_queue(), ^{ self->secondTap = NO; });
}
- (NSRange)tokenIn:(NodeText *)view at:(CGPoint)point {
    if(scribble || !view.textStorage.length)return NSMakeRange(0,0);
    CGPoint glyphPoint = CGPointMake(point.x-view.textContainerInset.left,point.y-view.textContainerInset.top);
    NSUInteger i = [view.layoutManager characterIndexForPoint:glyphPoint inTextContainer:view.textContainer fractionOfDistanceBetweenInsertionPoints:nil];
    if (i>=view.textStorage.length) return NSMakeRange(0,0);
    NSRange range;
    // The last tag glyph has separate kerning. Read through that attribute
    // boundary so recoloring #trips cannot accidentally recolor #trip.
    NSNumber *token = [view.textStorage attribute:@"TokenAction" atIndex:i longestEffectiveRange:&range inRange:NSMakeRange(0,view.textStorage.length)];
    if (!token || (!token.boolValue && view!=field)) return NSMakeRange(0,0);
    NSRange glyphs = [view.layoutManager glyphRangeForCharacterRange:NSMakeRange(i,1) actualCharacterRange:nil];
    return CGRectContainsPoint([view.layoutManager boundingRectForGlyphRange:glyphs inTextContainer:view.textContainer],glyphPoint)?range:NSMakeRange(0,0);
}
- (void)inlineAction:(UITapGestureRecognizer *)tap {
    if (field.markedTextRange) return;
    CGPoint point=[tap locationInView:field];
    NSRange range=[self tokenIn:field at:point];
    if(!range.length)return;
    NSNumber *token=[field.textStorage attribute:@"TokenAction" atIndex:range.location effectiveRange:nil];
    NSString *value = [field.text substringWithRange:range];
    if (token.boolValue) { [self showPlugin:range]; return; }
    if(!field.editable)return;
    UIAlertController *menu = [UIAlertController alertControllerWithTitle:value message:nil preferredStyle:UIAlertControllerStyleActionSheet];
    {
        NSURL *url = [NSURL URLWithString:value];
        if (!url.host.length || url.user || url.password || ![@[@"https",@"http"] containsObject:url.scheme.lowercaseString]) return;
        [menu addAction:[UIAlertAction actionWithTitle:@"Open link" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            [UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil];
        }]];
    }
    [menu addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    menu.popoverPresentationController.sourceView = field;
    menu.popoverPresentationController.sourceRect = CGRectMake(point.x,point.y,1,1);
    [self presentViewController:menu animated:YES completion:nil];
}
- (void)reorderKey:(UIKeyCommand *)cmd {
    if(!field.isFirstResponder || activeMirror || self.presentedViewController)return;
    BOOL down=[cmd.input isEqual:UIKeyInputDownArrow];
    uint32_t other=[self neighborFor:activeRow down:down];
    if(other)[self swapBullet:activeRow with:other down:down];
}
- (void)selectFromCaret {
    if(!field.isFirstResponder || activeMirror || mask || field.markedTextRange || ![self canSelectBranches])return;
    [self toggleBranch:activeRow];
    selectionFromEditor=selectedBranches!=nil;
}
- (void)escapeSelection {
    // Restoring a Cmd+A text range would replace the entire note on the next key.
    uint32_t target=selectionFromEditor && !self.presentedViewController && [self canSelectBranches]?edgeKey:0;
    [self endSelection];
    if(!target || activeMirror || ![visibleKeys containsObject:@(target)])return;
    if(activeRow!=target)[self loadRow:target selection:NSMakeRange(NSNotFound,0)];
    if(activeRow!=target)return;
    [self showActiveRow];
    field.selectedRange=NSMakeRange(field.text.length,0);
    [field becomeFirstResponder];[self revealCaret];
}
- (BOOL)atVisualEdge:(BOOL)up {
    if(field.selectedRange.length || !field.selectedTextRange)return NO;
    CGRect caret=[field caretRectForPosition:field.selectedTextRange.start];
    CGRect edge=[field caretRectForPosition:up?field.beginningOfDocument:field.endOfDocument];
    return !CGRectIsEmpty(caret) && !CGRectIsEmpty(edge) && fabs(CGRectGetMidY(caret)-CGRectGetMidY(edge))<=caret.size.height/2;
}
- (NSArray<UIKeyCommand *> *)keyCommands {
    NSMutableArray *keys = [NSMutableArray array];
    if(selectedBranches){
        [keys addObject:[UIKeyCommand keyCommandWithInput:UIKeyInputEscape modifierFlags:0 action:@selector(escapeSelection)]];
        [keys addObject:[UIKeyCommand keyCommandWithInput:@"c" modifierFlags:UIKeyModifierCommand action:@selector(copySelectedMarkdown)]];
        for(NSString *input in @[UIKeyInputUpArrow,UIKeyInputDownArrow,@"a"]){
            BOOL all=[input isEqual:@"a"];
            UIKeyCommand *range=[UIKeyCommand keyCommandWithInput:input modifierFlags:all?UIKeyModifierCommand:UIKeyModifierShift action:@selector(rangeKey:)];
            range.discoverabilityTitle=all?@"Select all on page":[input isEqual:UIKeyInputUpArrow]?@"Extend selection up":@"Extend selection down";
            range.wantsPriorityOverSystemBehavior=YES;[keys addObject:range];
        }
        for(int lift=0;lift<=1;lift++){
            UIKeyCommand *command=[UIKeyCommand keyCommandWithInput:@"\t" modifierFlags:lift?UIKeyModifierShift:0 action:@selector(nestSelection:)];
            command.discoverabilityTitle=lift?@"Outdent":@"Indent";
            command.wantsPriorityOverSystemBehavior=YES;[keys addObject:command];
        }
        uint32_t steps=blood_ios_group_steps(bookHandle,selectedBranches.bytes,selectedBranches.length/4,hideCompleted,rootKey);
        for(int down=0;down<=1;down++)if(steps&(1<<down)){
            UIKeyCommand *command=[UIKeyCommand keyCommandWithInput:down?UIKeyInputDownArrow:UIKeyInputUpArrow modifierFlags:UIKeyModifierCommand|UIKeyModifierShift action:@selector(stepSelection:)];
            command.discoverabilityTitle=down?@"Move down":@"Move up";
            command.wantsPriorityOverSystemBehavior=YES;[keys addObject:command];
        }
        for(int redo=0;redo<=1;redo++)if((redo?selectionRedo:selectionUndo).enabled){
            UIKeyCommand *command=[UIKeyCommand keyCommandWithInput:@"z" modifierFlags:UIKeyModifierCommand|(redo?UIKeyModifierShift:0) action:redo?@selector(redoSelectionMove):@selector(undoSelectionMove)];
            command.wantsPriorityOverSystemBehavior=YES;[keys addObject:command];
        }
        return keys;
    }
    if(bookHandle && !anchorKey && !field.markedTextRange && !local.locked && !self.presentedViewController){
        if(labCapture.enabled){
            UIKeyCommand *add=[UIKeyCommand keyCommandWithInput:@"n" modifierFlags:UIKeyModifierCommand action:@selector(capture)];
            add.discoverabilityTitle=@"Quick add";
            add.wantsPriorityOverSystemBehavior=YES;
            [keys addObject:add];
        }
        if(!field.isFirstResponder || !field.selectedRange.length)[keys addObject:[UIKeyCommand keyCommandWithInput:@"k" modifierFlags:UIKeyModifierCommand action:@selector(openFind)]];
        if(trail.count)[keys addObject:[UIKeyCommand keyCommandWithInput:@"[" modifierFlags:UIKeyModifierCommand action:@selector(goBack)]];
        if(snapshotMode && field.isFirstResponder && activeRow && activeRow!=rootKey && !activeMirror && !mask && [self canSelectBranches]){
            // UIKit keeps Cmd+A until the entire text is selected, and keeps
            // vertical text selection on interior lines of a wrapped bullet.
            BOOL full=NSEqualRanges(field.selectedRange,NSMakeRange(0,field.text.length));
            for(NSString *input in @[@"a",UIKeyInputUpArrow,UIKeyInputDownArrow]){
                BOOL all=[input isEqual:@"a"];
                if(all && !full)continue;
                if(!all && ![self atVisualEdge:[input isEqual:UIKeyInputUpArrow]])continue;
                UIKeyCommand *cmd=[UIKeyCommand keyCommandWithInput:input modifierFlags:all?UIKeyModifierCommand:UIKeyModifierShift action:@selector(selectFromCaret)];
                cmd.discoverabilityTitle=@"Select this bullet";cmd.wantsPriorityOverSystemBehavior=YES;[keys addObject:cmd];
            }
        }
        if(snapshotMode && field.isFirstResponder && !activeMirror && !mask)for(int down=0;down<2;down++){
            if(![self neighborFor:activeRow down:down])continue;
            UIKeyCommand *cmd=[UIKeyCommand keyCommandWithInput:down?UIKeyInputDownArrow:UIKeyInputUpArrow modifierFlags:UIKeyModifierCommand|UIKeyModifierShift action:@selector(reorderKey:)];
            cmd.discoverabilityTitle=down?@"Move down":@"Move up";
            cmd.wantsPriorityOverSystemBehavior=YES;[keys addObject:cmd];
        }
    }
    // Menu actions can dismiss the keyboard. History still belongs to the
    // outline, unless a sheet or another editor owns the next keystroke.
    if(bookHandle && !anchorKey && (!activeRow || !field.isFirstResponder)){
        if(field.markedTextRange || local.locked || self.presentedViewController || self.view.subviews.lastObject.accessibilityViewIsModal || [self pendingDayText])return keys;
        uint32_t available=[self availableHistory];
        for(int shift=0;shift<=1;shift++)if(available&(1<<shift)){
            UIKeyCommand *history=[UIKeyCommand keyCommandWithInput:@"z" modifierFlags:UIKeyModifierCommand|(shift?UIKeyModifierShift:0) action:@selector(rowKey:)];
            history.wantsPriorityOverSystemBehavior=YES;[keys addObject:history];
        }
        return keys;
    }
    if (!field.editable || (!field.isFirstResponder && !anchorKey)) return keys;
    if (bookHandle && !field.markedTextRange && !mask) {
        if(!snapshotMode)for (NSString *input in @[UIKeyInputUpArrow,UIKeyInputDownArrow]) {
            UIKeyCommand *cmd=[UIKeyCommand keyCommandWithInput:input modifierFlags:UIKeyModifierShift action:@selector(blockKey:)];
            cmd.wantsPriorityOverSystemBehavior=YES; [keys addObject:cmd];
        }
        if (anchorKey) {
            for (NSString *input in @[@"c",@"x",@"v",@"\b",UIKeyInputEscape]) {
                UIKeyCommand *cmd=[UIKeyCommand keyCommandWithInput:input modifierFlags:([input isEqual:@"\b"]||[input isEqual:UIKeyInputEscape])?0:UIKeyModifierCommand action:@selector(blockKey:)];
                cmd.wantsPriorityOverSystemBehavior=YES; [keys addObject:cmd];
            }
            return keys;
        }
        NSMutableArray *inputs=[NSMutableArray arrayWithObject:@"z"];
        [inputs addObject:@"\t"];
        if(snapshotMode && !labCopy && !activeMirror && activeRow!=rootKey && !outlineQuery){
            for(NSString *arrow in @[UIKeyInputUpArrow,UIKeyInputDownArrow]){
                UIKeyCommand *cmd=[UIKeyCommand keyCommandWithInput:arrow modifierFlags:UIKeyModifierCommand action:@selector(rowKey:)];
                cmd.wantsPriorityOverSystemBehavior=YES;
                [keys addObject:cmd];
            }
        }
        if (!NSMaxRange(field.selectedRange)) [inputs addObject:UIKeyInputLeftArrow];
        if (field.selectedRange.location==field.text.length) [inputs addObject:UIKeyInputRightArrow];
        if ([self atVisualEdge:YES]) [inputs addObject:UIKeyInputUpArrow];
        if ([self atVisualEdge:NO]) [inputs addObject:UIKeyInputDownArrow];
        for (NSString *input in inputs) {
            BOOL undo=[input isEqual:@"z"];
            for (int shift=0;shift<((undo||[input isEqual:@"\t"])?2:1);shift++) {
                UIKeyCommand *c=[UIKeyCommand keyCommandWithInput:input modifierFlags:(undo?UIKeyModifierCommand:0)|(shift?UIKeyModifierShift:0) action:@selector(rowKey:)];
                c.wantsPriorityOverSystemBehavior=YES; [keys addObject:c];
            }
        }
    }
    if (mask && !field.markedTextRange) for (NSString *key in @[UIKeyInputUpArrow,UIKeyInputDownArrow,UIKeyInputEscape,@"\t"]) {
        UIKeyCommand *cmd = [UIKeyCommand keyCommandWithInput:key modifierFlags:0 action:@selector(navigate:)];
        cmd.wantsPriorityOverSystemBehavior = YES;
        [keys addObject:cmd];
    }
    for (NSString *key in @[@"b",@"i",@"x",@"u",@"h",@"s",@"k",@"v"]) {
        if (!field.selectedRange.length && [key isEqualToString:@"k"]) continue;
        UIKeyModifierFlags mods = UIKeyModifierCommand;
        if ([@[@"x",@"h",@"s",@"v"] containsObject:key]) mods |= UIKeyModifierShift;
        UIKeyCommand *cmd = [UIKeyCommand keyCommandWithInput:key modifierFlags:mods action:@selector(shortcut:)];
        cmd.wantsPriorityOverSystemBehavior = YES;
        [keys addObject:cmd];
    }
    return keys;
}
- (void)blockKey:(UIKeyCommand *)cmd {
    if (field.markedTextRange) return;
    NSUInteger action=[@[@"c",@"x",@"v",@"\b",UIKeyInputEscape] indexOfObject:cmd.input];
    if (action!=NSNotFound) { [self selectionAction:(int)action]; return; }
    if (!anchorKey) { [self selectThrough:activeRow]; return; }
    NSInteger i=[visibleKeys indexOfObject:@(edgeKey)];
    if (i==NSNotFound) return;
    i+=[cmd.input isEqual:UIKeyInputUpArrow]?-1:1;
    if (i>=0 && i<visibleKeys.count) [self selectThrough:visibleKeys[i].unsignedIntValue];
}
- (void)rowKey:(UIKeyCommand *)cmd {
    if (field.markedTextRange) return;
    BOOL shift=cmd.modifierFlags&UIKeyModifierShift;
    if ([cmd.input isEqual:@"z"]) { [self change:shift?10:9]; return; }
    if ([cmd.input isEqual:@"\t"]) { [self change:shift?5:4]; return; }
    BOOL back=[cmd.input isEqual:UIKeyInputLeftArrow]||[cmd.input isEqual:UIKeyInputUpArrow];
    BOOL vertical=[cmd.input isEqual:UIKeyInputUpArrow]||[cmd.input isEqual:UIKeyInputDownArrow];
    if(vertical && (cmd.modifierFlags&UIKeyModifierCommand)){
        if(!mask && field.isFirstResponder && [self outlineCommands:1u<<(back?21:22)])
            [self toggleRow:activeRow operation:2];
        return;
    }
    BOOL keepColumn=vertical && field.text.length;
    CGFloat column=0;
    if(keepColumn){
        if(![self atVisualEdge:back])return;
        CGRect caret=[field caretRectForPosition:field.selectedTextRange.start];
        column=CGRectGetMidX([field convertRect:caret toView:paper]);
    }
    NSInteger index=[visibleKeys indexOfObject:@(activeMirror?:activeRow)];
    if (index==NSNotFound) return;
    if(back && !activeMirror)index--;
    if(index<0)return;
    uint32_t anchor=visibleKeys[index].unsignedIntValue,children[256*5];
    uint32_t limit=expandedMirrors[@(anchor)].unsignedIntValue;
    NSInteger n=limit?blood_ios_mirror_children(bookHandle,anchor,children,limit*5):0;
    NSInteger slot=activeMirror?(NSInteger)mirrorSlot+(back?-1:1):back?n-1:0;
    if(slot>=0 && slot<n)[self visitRow:children[slot*5+1] mirror:anchor slot:(uint32_t)slot];
    else if(back)[self visitRow:anchor];
    else if(index+1<visibleKeys.count)[self visitRow:visibleKeys[index+1].unsignedIntValue];
    else return;
    if(keepColumn && field.editable){
        CGRect edge=[field caretRectForPosition:back?field.endOfDocument:field.beginningOfDocument];
        CGFloat x=[field convertPoint:CGPointMake(column,0) fromView:paper].x;
        UITextPosition *position=[field closestPositionToPoint:CGPointMake(x,CGRectGetMidY(edge))];
        if(position)field.selectedTextRange=[field textRangeFromPosition:position toPosition:position];
    }else if (back) field.selectedRange=NSMakeRange(field.text.length,0);
    [self revealCaret];
}
- (void)shortcut:(UIKeyCommand *)cmd {
    if (field.markedTextRange) return;
    if ([cmd.input.lowercaseString isEqualToString:@"v"]) {
        [field pasteText:UIPasteboard.generalPasteboard.string toRange:field.selectedTextRange literal:YES];
        return;
    }
    NSUInteger index = [@[@"b",@"i",@"x",@"u",@"h",@"s",@"k"] indexOfObject:cmd.input.lowercaseString];
    if (index < 7) [self command:(UIButton *)bar.arrangedSubviews[index]];
}
- (void)pinToKeyboard:(BOOL)pinned {
    // Dynamic Type can reflow the receipt after the editor gets its trait change.
    // Follow the panel itself instead of subtracting a cached label height.
    NSLayoutConstraint *edge=receiptPanel&&!receiptPanel.hidden?receiptBottom:pinned?pageBottom:readingBottom;
    if(!paper || !edge || edge.active)return;
    pageBottom.active=readingBottom.active=receiptBottom.active=NO;
    edge.active=YES;
}
- (void)textViewDidBeginEditing:(UITextView *)v {
    if(receipt)[self clearReceipt];
    [self pinToKeyboard:YES];[self refresh];
    if(snapshotMode || stripDay || spotlight)[self rebuildRows];
    [self alignSpotlight];
}
- (void)textViewDidEndEditing:(UITextView *)v {
    [self pinToKeyboard:statusBottom.active];
    if (bookHandle) blood_ios_break_run(bookHandle);
    raw = 0; [self refresh];
    if(!switching && (outlineQuery || returningRow || (hideCompleted && !snapshotMode && activeRow))){
        NSData *before=projection;returningRow=0;
        [self indexRowsKeeping:0];[self restoreVisibleEditor:before];
    }
    if(snapshotMode || stripDay || spotlight)[self rebuildRows];
    if([self pinnedWeekHeight] && CGRectIntersectsRect(paper.bounds,field.frame) && CGRectGetMinY(field.frame)<CGRectGetMaxY(weekStrip.frame))
        [self showActiveRow];
    if(rootKey && activeRow!=rootKey){
        uint32_t dummy=0,count=blood_ios_backlinks(bookHandle,rootKey,&dummy,0);
        if(count!=backlinkCount){backlinkCount=count;[UIView performWithoutAnimation:^{[self rebuildRows];}];}
    }
}
- (BOOL)textView:(UITextView *)v shouldChangeTextInRange:(NSRange)range replacementText:(NSString *)text {
    typingKind=0;
    if(!v.editable)return NO;
    if (v.markedTextRange || painting) return YES;
    // During rapid input UIKit can propose the first word as a correction
    // for an entire phrase, even before resignFirstResponder. Never discard
    // the later words under a collapsed caret. Selection, paste, IME and
    // ordinary spelling corrections still take their normal paths.
    if(!field.pasting && !v.selectedRange.length && text.length && range.length>text.length &&
       NSMaxRange(range)==v.selectedRange.location && NSMaxRange(range)<=v.text.length &&
       [NSCharacterSet.whitespaceCharacterSet characterIsMember:[v.text characterAtIndex:range.location+text.length]] &&
       [v.text compare:text options:NSLiteralSearch|NSCaseInsensitiveSearch range:NSMakeRange(range.location,text.length)]==NSOrderedSame &&
       [v.text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet.invertedSet options:0 range:NSMakeRange(range.location+text.length,range.length-text.length)].location!=NSNotFound)return NO;
    if (mask && [text isEqualToString:@"\n"]) { [self pick:matches[choice]]; return NO; }
    if ([text isEqualToString:@"\n"] && [field unquote:YES]) return NO;
    if (bookHandle) {
        if (!field.pasting && [text isEqual:@"\n"]) { [self change:7]; return NO; }
        if (snapshotMode && !field.pasting && !range.length && range.location<=2 && NSEqualRanges(range,v.selectedRange) &&
            ([text isEqual:@" "] || [text isEqual:@"]"]) && [self setMarker:[text characterAtIndex:0]])return NO;
        if (v.text.length-range.length+text.length>16384) return NO;
        beforeText=v.selectedRange;
        if (!beforeText.length && !field.pasting) {
            if (!range.length && text.length && [text rangeOfComposedCharacterSequenceAtIndex:0].length==text.length) typingKind=1;
            if (range.length && !text.length) typingKind=range.location<beforeText.location?2:3;
        }
    }
    NSRange expanded = range;
    if (lastStyles.length == v.textStorage.length*2 && range.length) {
        uint32_t edges[2] = {range.location, NSMaxRange(range)};
        if (blood_ios_expand(lastStyles.bytes,lastStyles.length/2,previous,edges,2)) {
            if (text.length) return NO;
            expanded = NSMakeRange(edges[0],edges[1]-edges[0]);
        }
    }
    for (LinkPencil *chip in chips) {
        if (chip.hidden || chip.tag != 6) continue;
        NSRange dest = chip.destination;
        if (NSIntersectionRange(range,dest).length) expanded = NSUnionRange(expanded,dest);
        if (text.length && !range.length && range.location >= dest.location && range.location <= NSMaxRange(dest)) raw = dest.location;
    }
    if (!NSEqualRanges(range,expanded)) {
        v.selectedRange = expanded;
        if (text.length) [v insertText:text]; else [v deleteBackward];
        return NO;
    }
    return YES;
}
- (void)textViewDidChangeSelection:(UITextView *)v {
    if (switching) return;
    if (!painting && !v.markedTextRange && [storedText isEqual:v.text]) {
        if (!NSEqualRanges(beforeText,v.selectedRange) && !typingKind) blood_ios_break_run(bookHandle);
        beforeText=v.selectedRange;
    }
    if (!painting) {
        [foldTimer invalidate];
        if (v.isFirstResponder && !v.selectedRange.length && !v.markedTextRange) {
            __weak Editor *owner = self;
            foldTimer = [NSTimer scheduledTimerWithTimeInterval:.15 repeats:NO block:^(NSTimer *timer){
                [timer invalidate];
                Editor *e=owner;
                if(e && !e->mask)[e refresh];
            }];
        }
    }
    if (secondTap && v.selectedRange.length && !painting && !v.markedTextRange) {
        secondTap = NO;
        if (tappedWord.length && NSMaxRange(tappedWord)<=v.text.length && !NSEqualRanges(tappedWord,v.selectedRange))
            v.selectedRange = tappedWord;
    }
    [UIMenuSystem.mainSystem setNeedsRebuild];
    [self refresh];
}
- (uint32_t)outlineCommands:(uint32_t)requested {
    uint32_t key=activeRow,scopeInfo[4];
    if(!snapshotMode || !key || activeMirror || labCopy || local.locked || local.unsaved || !local ||
       anchorKey || scribble || [self pendingDayText] || !blood_ios_scope(bookHandle,key,scopeInfo,4))return 0;
    uint32_t allowed=0;
    if((requested&(1u<<25)) && blood_ios_lock_action(bookHandle,key)==1)allowed|=1u<<25;
    if(key!=rootKey)allowed|=1u<<23;
    if(outlineQuery)return allowed&requested;
    if(requested&(3u<<27))allowed|=[self todayActions:key];
    allowed|=1u<<16;
    if(key==rootKey)return allowed&requested;
    if((requested&(1u<<15)) && [self canPickMove:key])allowed|=1u<<15;
    if((requested&(1u<<17)) && [self neighborFor:key down:NO])allowed|=1u<<17;
    if((requested&(1u<<18)) && [self neighborFor:key down:YES])allowed|=1u<<18;
    if(requested&(3u<<19))allowed|=blood_ios_group_edges(bookHandle,&key,1,hideCompleted)<<19;
    if(scopeInfo[1]>scopeInfo[0]+1 && scopeInfo[0]<rowIndex.length/16)
        allowed|=1u<<(((const uint32_t *)rowIndex.bytes)[4*scopeInfo[0]+2]?22:21);
    if([self canSelectBranches])allowed|=1u<<24;
    if(requested&(1u<<26)){
        uint32_t pos[4]={slashOrder[0],slashOrder[0],0,0};
        if(blood_ios_delete(bookHandle,key,rootKey,false,pos,4))allowed|=1u<<26;
    }
    return allowed&requested;
}
- (void)textViewDidChange:(UITextView *)v {
    if (switching) return;
    [self storeRow];
    [self refresh];
    // Rebuilding every visible mirror on each key can leave UIKit applying
    // the first word's correction to the whole phrase at Return. Save and
    // restyle immediately; only other occurrences can wait for a typing gap.
    if (paper && MAX(RowMinimum,ceil([field sizeThatFits:CGSizeMake(field.bounds.size.width,CGFLOAT_MAX)].height))!=editorHeight) [self rebuildRows];
    if(paper && snapshotMode && !v.markedTextRange){
        [previewTimer invalidate];
        __weak Editor *owner=self;
        previewTimer=[NSTimer scheduledTimerWithTimeInterval:.15 repeats:NO block:^(NSTimer *timer){
            Editor *e=owner;if(!e || e->field.markedTextRange)return;
            if(e->outlineQuery)[e indexRows];
            [e rebuildRows];[e revealCaret];
        }];
    }
    [self revealCaret];
    if (!v.markedTextRange && v.isFirstResponder && !v.selectedRange.length) {
        NSData *data = [v.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint32_t bits=0;
        if(snapshotMode){
            if(!activeMirror && !labCopy && !local.unsaved && v.editable)
                bits=blood_ios_row_slash(bookHandle,activeRow,data.bytes,data.length/2,v.selectedRange.location,slashOrder,32);
            if(bits>>15)bits=(bits&0x7fff)|[self outlineCommands:bits];
            if(disabledPlugins&DailyOff)bits &= ~(1u<<13);
        }else{
            bits=blood_ios_slash(data.bytes,data.length/2,v.selectedRange.location,slashOrder,1);
            for(int i=1;i<=8;i++)slashOrder[i]=i;
            slashOrder[9]=0;
        }
        if(bits)suggestionRange=NSMakeRange(slashOrder[0],v.selectedRange.location-slashOrder[0]);
        uint32_t n=!bits && bookHandle && !labCopy ? blood_ios_suggest(bookHandle,activeRow,data.bytes,data.length/2,v.selectedRange.location,(disabledPlugins&DailyOff)?0:[self calendarKey:NSDate.date],suggestions,25) : 0;
        if(n)suggestionRange=NSMakeRange(suggestions[0],v.selectedRange.location-suggestions[0]);
        tagMatches=nil;
        if(!bits && !n && snapshotMode && !activeMirror && !labCopy && !local.unsaved && v.editable && [v.text containsString:@"#"]){
            NSMutableData *buffer=[NSMutableData dataWithLength:16384*sizeof(uint16_t)];
            uint16_t *out=buffer.mutableBytes;
            n=blood_ios_tag_suggest(bookHandle,activeRow,data.bytes,data.length/2,v.selectedRange.location,out,16384);
            if(n){
                suggestionRange=NSMakeRange(out[0],v.selectedRange.location-out[0]);
                NSMutableArray *tags=[NSMutableArray arrayWithCapacity:n];
                for(uint32_t i=0,p=1;i<n;i++){
                    uint32_t length=out[p++];
                    [tags addObject:[NSString stringWithCharacters:out+p length:length]];
                    p+=length;
                }
                tagMatches=tags;
            }
        }
        suggestionSource=(bits || n)?v.text.copy:nil;suggestionRow=activeRow;
        // The command catalog now spans the whole low word. Keep suggestion
        // counts separate or /mirror would be read as a note-link result.
        [self showCommands:bits|((uint64_t)n<<32)];
    }
    // A quote prefix can change without changing the text view's size.
    [v setNeedsLayout];
}
- (void)showCommands:(uint64_t)bits {
    mask = bits;
    ((UIButton *)[bar viewWithTag:14]).enabled=!bits;
    commands.hidden = !bits;
    commandBackdrop.hidden=YES;
    if(!bits && paper.contentInset.bottom)paper.contentInset=UIEdgeInsetsZero;
    [UIMenuSystem.mainSystem setNeedsRebuild];
    for(UIButton *item in matches)if(item.tag>=100)[item removeFromSuperview];
    matches=nil;
    if (!bits) return;
    NSMutableArray *items = [NSMutableArray array];
    uint32_t n=bits>>32;
    CGFloat width=MIN(n?318:260,self.view.bounds.size.width-24);
    BOOL subtitle=n && !tagMatches;
    CGFloat rowHeight=MAX(subtitle?56:44,MIN(subtitle?78:64,[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight+(subtitle?34:16)));
    for (UIView *view in commands.subviews) if([view isKindOfClass:UIButton.class])view.hidden=YES;
    for(int i=1;!n && i<32 && slashOrder[i];i++){
        if(!(bits & (1u<<(slashOrder[i]-1))))continue;
        UIButton *view=(UIButton *)[commands viewWithTag:19+slashOrder[i]];
        view.hidden=NO;
        view.frame = CGRectMake(6,6+rowHeight*items.count,width-12,rowHeight);
        [items addObject:view];
    }
    NSData *query=nil;
    if(n && !tagMatches){
        NSString *trigger=[field.text substringWithRange:suggestionRange];
        query=[[trigger substringFromIndex:[trigger hasPrefix:@"@"]?1:2] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    }
    for(uint32_t i=0;i<n;i++){
        if(tagMatches){
            NSString *name=tagMatches[i];uint32_t color=tagColors[name.lowercaseString].unsignedIntValue;
            UIButton *item=[UIButton buttonWithType:UIButtonTypeCustom];
            item.tag=130+i;item.layer.cornerRadius=10;item.accessibilityLabel=name;
            item.frame=CGRectMake(6,6+rowHeight*i,width-12,rowHeight);
            UIButtonConfiguration *chip=UIButtonConfiguration.filledButtonConfiguration;
            chip.title=name;chip.titleLineBreakMode=NSLineBreakByTruncatingMiddle;
            chip.baseForegroundColor=TagInk(color);chip.baseBackgroundColor=Palette(blood_ios_fill(color,true),blood_ios_fill(color,false));
            chip.background.strokeWidth=1;chip.background.strokeColor=[TagInk(color) colorWithAlphaComponent:.18];
            chip.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
            chip.contentInsets=NSDirectionalEdgeInsetsMake(3,9,3,9);
            UIButton *pill=[UIButton buttonWithConfiguration:chip primaryAction:nil];
            pill.userInteractionEnabled=NO;pill.isAccessibilityElement=NO;
            pill.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;
            pill.translatesAutoresizingMaskIntoConstraints=NO;[item addSubview:pill];
            [NSLayoutConstraint activateConstraints:@[[pill.centerYAnchor constraintEqualToAnchor:item.centerYAnchor],[pill.trailingAnchor constraintLessThanOrEqualToAnchor:item.trailingAnchor constant:-10],[pill.heightAnchor constraintLessThanOrEqualToAnchor:item.heightAnchor constant:-4]]];
            if(i==0 && [name isEqual:[suggestionSource substringWithRange:suggestionRange]]){
                item.accessibilityLabel=[@"Keep " stringByAppendingString:name];
                UILabel *keep=[UILabel new];keep.text=@"Keep";keep.textColor=UIColor.labelColor;
                keep.isAccessibilityElement=NO;keep.translatesAutoresizingMaskIntoConstraints=NO;
                keep.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;
                keep.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline compatibleWithTraitCollection:keep.traitCollection];
                keep.adjustsFontForContentSizeCategory=YES;
                [item addSubview:keep];
                [keep setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
                [NSLayoutConstraint activateConstraints:@[[keep.leadingAnchor constraintEqualToAnchor:item.leadingAnchor constant:10],[keep.centerYAnchor constraintEqualToAnchor:item.centerYAnchor],[pill.leadingAnchor constraintEqualToAnchor:keep.trailingAnchor constant:8]]];
            }else [pill.leadingAnchor constraintEqualToAnchor:item.leadingAnchor constant:10].active=YES;
            [item addTarget:self action:@selector(pick:) forControlEvents:UIControlEventTouchUpInside];
            [commands addSubview:item];[items addObject:item];continue;
        }
        BOOL date=suggestions[1+2*i]==2;
        uint32_t value=suggestions[2+2*i];
        for(int calendar=0;calendar<=1;calendar++){
            if(calendar && (!date || (i+1<n && suggestions[3+2*i]==2)))break;
            UIButtonConfiguration *config=UIButtonConfiguration.plainButtonConfiguration;
            config.image=[UIImage systemImageNamed:date?@"calendar":@"link"];
            config.title=calendar?@"Pick a date…":date?[self dayLabel:value]:[self titleForKey:value];
            if(date && !calendar){
                NSDate *day=[self dateForDay:value];
                NSDateFormatter *fmt=[NSDateFormatter new];
                [fmt setLocalizedDateFormatFromTemplate:value/10000==[self calendarKey:NSDate.date]/10000?@"EEEMMMd":@"EEEMMMdy"];
                NSCalendar *cal=NSCalendar.currentCalendar;
                uint32_t period=query.length?blood_ios_period(query.bytes,query.length/2,i):0;
                if(period)config.title=@[@"",@"Next week",@"Next month",@"Next year",@"Last week",@"Last month",@"Last year"][period];
                if(period || [cal isDateInToday:day] || [cal isDateInTomorrow:day] || [cal isDateInYesterday:day])config.subtitle=[fmt stringFromDate:day];
                else config.title=[fmt stringFromDate:day];
            }else if(!date){
                uint32_t branch[4];
                if(blood_ios_scope(bookHandle,value,branch,4))config.subtitle=[self titleForKey:branch[3]];
            }
            config.subtitleLineBreakMode=NSLineBreakByTruncatingTail;
            config.contentInsets=NSDirectionalEdgeInsetsMake(1,10,1,10);
            config.subtitleTextAttributesTransformer=^NSDictionary *(NSDictionary *attributes){
                NSMutableDictionary *style=attributes.mutableCopy;style[NSForegroundColorAttributeName]=[UIColor.labelColor colorWithAlphaComponent:.8];return style;
            };
            config.titleLineBreakMode=NSLineBreakByTruncatingTail;config.imagePadding=10;
            UIButton *item=[UIButton buttonWithConfiguration:config primaryAction:nil];
            item.tag=calendar?120:100+i;item.layer.cornerRadius=10;
            item.maximumContentSizeCategory=UIContentSizeCategoryExtraExtraExtraLarge;
            item.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
            item.frame=CGRectMake(6,6+rowHeight*items.count,width-12,rowHeight);
            [item addTarget:self action:@selector(pick:) forControlEvents:UIControlEventTouchUpInside];
            [commands addSubview:item];[items addObject:item];
        }
    }
    matches = items;
    commands.accessibilityElements=items;
    choice = 0;
    commands.contentOffset=CGPointZero;
    [self layoutCommands];
    [self navigate:nil];
    if(commands.showsVerticalScrollIndicator)[commands flashScrollIndicators];
    if(UIAccessibilityIsVoiceOverRunning())UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,[NSString stringWithFormat:@"%lu suggestions. %@",(unsigned long)matches.count,matches.firstObject.accessibilityLabel]);
}
- (void)layoutCommands {
    uint32_t n=mask>>32;
    BOOL subtitle=n && !tagMatches;
    CGFloat rowHeight=matches.firstObject.bounds.size.height;
    if(!rowHeight)return;
    CGFloat width=MIN((n || snapshotMode) && paper?440:n?318:260,self.view.bounds.size.width-24);
    for(UIButton *item in matches){CGRect frame=item.frame;frame.size.width=width-12;item.frame=frame;}
    CGFloat height = 12+rowHeight*matches.count;
    commands.contentSize = CGSizeMake(width,height);
    UIView *surface=paper?:field;
    CGFloat bottom = CGRectGetMaxY([surface convertRect:surface.bounds toView:self.view])-6;
    CGRect caret = [field convertRect:[field caretRectForPosition:field.selectedTextRange.start] toView:self.view];
    if((n || snapshotMode) && paper){
        // Keep the picker at the keyboard edge as the results change. Reserve
        // scrolling room even for a trigger typed in the last line of a note.
        CGFloat room=MAX(rowHeight+12,paper.bounds.size.height-MAX(92,[UIFont preferredFontForTextStyle:UIFontTextStyleBody].lineHeight+44));
        CGFloat rows=MAX(1,MIN(subtitle?3:4,tagMatches?(room-12)/rowHeight:floor((room-12)/rowHeight)));
        height=MIN(height,12+rows*rowHeight);
        if(paper.contentInset.bottom!=height+10){
            paper.contentInset=UIEdgeInsetsMake(0,0,height+10,0);
            [self revealCaret];
        }
        commands.frame=CGRectMake((self.view.bounds.size.width-width)/2,bottom-height,width,height);
        commandBackdrop.frame=CGRectMake(0,bottom-height-4,self.view.bounds.size.width,height+10);
        commandBackdrop.hidden=NO;
    }else{
        CGFloat below = bottom-CGRectGetMaxY(caret)-8, above = CGRectGetMinY(caret)-self.view.safeAreaInsets.top-8;
        height = MIN(height,MIN(188,MAX(56,MAX(above,below))));
        CGFloat y = below >= height ? CGRectGetMaxY(caret)+8 : CGRectGetMinY(caret)-height-8;
        commands.frame = CGRectMake(MAX(12,MIN(caret.origin.x-16,self.view.bounds.size.width-width-12)),y,width,height);
    }
    commands.layer.mask=nil;
    if(!commandBackdrop.hidden && commands.contentSize.height>height){
        CAGradientLayer *fade=[CAGradientLayer layer];
        fade.locations=@[@0,@(10/height),@(1-10/height),@1];commands.layer.mask=fade;
    }
    [self scrollViewDidScroll:commands];
    commands.showsVerticalScrollIndicator=commands.contentSize.height>height;
    commands.verticalScrollIndicatorInsets=UIEdgeInsetsMake(10,0,10,0);
}
- (void)navigate:(UIKeyCommand *)key {
    if (!mask || field.markedTextRange) return;
    if ([key.input isEqual:UIKeyInputEscape]) { [self showCommands:0]; return; }
    if ([key.input isEqual:@"\t"]) { [self pick:matches[choice]]; return; }
    if (key) choice = (choice+matches.count+([key.input isEqual:UIKeyInputUpArrow] ? -1 : 1))%matches.count;
    for (UIButton *item in matches) {
        item.tintColor = UIColor.labelColor;
        if(item==matches[choice])item.accessibilityTraits|=UIAccessibilityTraitSelected;
        else item.accessibilityTraits&=~UIAccessibilityTraitSelected;
        item.backgroundColor = item == matches[choice] ? [UIColor.labelColor colorWithAlphaComponent:.08] : UIColor.clearColor;
        item.layer.borderWidth=item==matches[choice] && UIAccessibilityDarkerSystemColorsEnabled()?2:0;
        item.layer.borderColor=UIColor.labelColor.CGColor;
    }
    [commands scrollRectToVisible:CGRectInset(matches[choice].frame,0,-6) animated:NO];
    if(key && UIAccessibilityIsVoiceOverRunning())UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,matches[choice].accessibilityLabel);
}
- (void)insertReference:(uint32_t)value date:(BOOL)date range:(NSRange)range {
    if(field.markedTextRange || !field.editable || NSMaxRange(range)>field.text.length)return;
    NSString *token=date?[NSString stringWithFormat:@"%04u-%02u-%02u",value/10000,value/100%100,value%100]:[self referenceForKey:value];
    if(!token)return;
    NSUInteger remaining=maxUnits-(field.text.length-range.length);
    if(token.length+4>remaining){[self showReceipt:@"This note is too long to add that link" key:nil];return;}
    NSCharacterSet *space=NSCharacterSet.whitespaceAndNewlineCharacterSet;
    BOOL lead=range.location && !range.length && ![space characterIsMember:[field.text characterAtIndex:range.location-1]];
    BOOL tail=NSMaxRange(range)==field.text.length || ![space characterIsMember:[field.text characterAtIndex:NSMaxRange(range)]];
    NSUInteger extra=remaining-token.length-4;
    [field becomeFirstResponder];field.selectedRange=range;
    [field insertText:[NSString stringWithFormat:@"%@[[%@]]%@",lead && extra?@" ":@"",token,tail && extra>lead?@" ":@""]];
    [self revealCaret];
}
- (void)pick:(UIButton *)sender {
    if (!mask || field.markedTextRange || ![matches containsObject:sender]) return;
    [self showCommands:0];
    if(!field.editable || field.selectedRange.length || NSMaxRange(suggestionRange)!=field.selectedRange.location)return;
    if(activeRow!=suggestionRow || ![field.text isEqual:suggestionSource])return;
    if(sender.tag==26){[self command:sender];return;}
    if(sender.tag>=130){
        if(local.unsaved || labCopy || activeMirror)return;
        NSString *tag=tagMatches[sender.tag-130];
        NSUInteger remaining=maxUnits-(field.text.length-suggestionRange.length);
        if(tag.length>remaining){[self showReceipt:@"This note is too long to add that tag" key:nil];return;}
        field.selectedRange=suggestionRange;
        [field insertText:tag.length<remaining?[tag stringByAppendingString:@" "]:tag];
        [self revealCaret];
        return;
    }
    if(sender.tag>=35 && sender.tag<=48){
        uint32_t command=(uint32_t)sender.tag-20,key=activeRow;
        if(![self outlineCommands:1u<<command] || self.presentedViewController)return;
        NSRange query=suggestionRange;
        NSString *kept=[field.text stringByReplacingCharactersInRange:query withString:@""];
        field.selectedRange=query;[field deleteBackward];[self storeRow];
        if(activeRow!=key || local.unsaved || ![field.text isEqual:kept] || ![storedText isEqual:kept])return;
        switch(command){
            case 15:case 16:[self pickDestinationForMirror:command==16?key:0];break;
            case 17:case 18:[self swapBullet:key with:[self neighborFor:key down:command==18] down:command==18];break;
            case 19:case 20:{
                NSRange caret=field.selectedRange;
                uint32_t moved=[self commitAppend:^uint32_t(uint64_t h){return blood_ios_move_edge(h,&key,1,command-18,self->hideCompleted,caret.location);}];
                if(!moved){[self showReceipt:@"Couldn’t move this bullet" key:nil];break;}
                [self loadRow:key selection:caret];[self showActiveRow];[self highlightRow];
                [self showReceipt:command==19?@"Moved to top":@"Moved to bottom" key:nil action:Reordered];break;
            }
            case 21:case 22:[self toggleRow:key operation:2];break;
            case 23:[self openBranch:key query:nil here:NO];break;
            case 24:[self selectThrough:key];break;
            case 25:[self confirmLock:key protect:YES];break;
            case 26:[self trashBranch:key confirm:YES];break;
            case 27:case 28:[self sendToToday:key mirror:command==28];break;
        }
        return;
    }
    if(sender.tag>=32 && sender.tag<=34){
        if(sender.tag==33 && (disabledPlugins&DailyOff))return;
        field.selectedRange=suggestionRange;
        [field insertText:sender.tag==32?@"[[":sender.tag==33?@"@":@"#"];
        return;
    }
    if(sender.tag>=28 && sender.tag<=31){
        if(![self setMarker:101+sender.tag-28])[self showReceipt:@"Couldn’t change the bullet style" key:nil];
        return;
    }
    if(sender.tag>=100){
        NSRange range=suggestionRange;
        uint32_t key=activeRow;NSString *source=field.text.copy;
        if(field.selectedRange.location!=NSMaxRange(range) || field.selectedRange.length)return;
        __weak Editor *owner=self;
        void (^insert)(uint32_t,BOOL)=^(uint32_t value,BOOL date){
            Editor *e=owner;
            if(!e || key!=e->activeRow || e->field.markedTextRange || ![source isEqual:e->field.text])return;
            [e insertReference:value date:date range:range];
        };
        if(sender.tag==120){
            [self pickDate:suggestions[2] insert:^(NSDate *date){insert([owner calendarKey:date],YES);}];
        }else{
            NSUInteger i=2*(sender.tag-100);
            insert(suggestions[i+2],suggestions[i+1]==2);
        }
        return;
    }
    [self apply:sender.tag range:field.selectedRange url:@"" label:@""];
}
- (void)advanceMarkers {
    CGFloat t = MIN(1,(CACurrentMediaTime()-motionStart)/.13);
    if (field.markedTextRange || !field.isFirstResponder || field.selectedRange.length ||
        ![lastSource isEqualToData:[field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding]]) t=1;
    if (t>=1) { [motion invalidate]; motion=nil; moving=nil; [self refresh]; return; }
    CGFloat progress = 1-pow(1-t,3);
    UIFont *font = [UIFont fontWithName:@"Geist-Regular" size:ReadingFont().pointSize];
    const uint16_t *styles = lastStyles.bytes;
    painting = YES;
    [field.textStorage beginEditing];
    [moving enumerateIndexesUsingBlock:^(NSUInteger i, BOOL *stop){
        CGFloat width = [[self->field.text substringWithRange:NSMakeRange(i,1)] sizeWithAttributes:@{NSFontAttributeName:font}].width;
        CGFloat amount = styles[i]==256 ? progress : 1-progress;
        [self->field.textStorage addAttributes:@{NSFontAttributeName:font,NSKernAttributeName:@((amount-1)*width),NSForegroundColorAttributeName:[UIColor.secondaryLabelColor colorWithAlphaComponent:.65*amount]} range:NSMakeRange(i,1)];
    }];
    [field.textStorage endEditing];
    for (LinkPencil *chip in chips) if (!chip.hidden) {
        UITextPosition *pos = [field positionFromPosition:field.beginningOfDocument offset:chip.destination.location];
        CGRect rect = [field caretRectForPosition:pos];
        CGFloat offset = chip.tag==10 ? [@"=" sizeWithAttributes:@{NSFontAttributeName:font}].width : 0;
        [chip placeAt:rect offset:offset];
    }
    painting = NO;
}
- (void)refresh {
    if (switching || painting || field.markedTextRange) return;
    if (mask) [self showCommands:0];
    NSRange r = field.selectedRange;
    BOOL focused = field.isFirstResponder && r.location != NSNotFound;
    BOOL selection = focused && r.length;
    BOOL nesting=snapshotMode&&!labCopy;
    BOOL linked=labCopy && !outlineQuery && !activeMirror && activeRow;
    BOOL canCheck=labCopy && activeRow && [self canComplete:activeRow];
    BOOL select=!selection && !activeMirror && activeRow && activeRow!=rootKey && [self canSelectBranches];
    barWidth.constant = selection ? 398 : outlineQuery ? (labCopy && !canCheck?164:212) : nesting ? 306 : labCopy ? (canCheck?306:258) : 164;
    if(nesting && !selection && !activeMirror && field.editable)barWidth.constant+=46;
    if(select)barWidth.constant+=46;
    divider.hidden = !selection;
    for (UIButton *b in bar.arrangedSubviews) {
        b.hidden = b.tag < 7 ? !selection : b.tag != 12 && (selection || (b.tag>=9 && !nesting));
        if(b.tag==13)b.hidden=selection || !nesting || activeMirror || !field.editable;
        if(b.tag==14)b.hidden=!select;
        if(b.tag==11)b.enabled=activeRow!=0;
        if((b.tag==9 || b.tag==10) && labCopy){
            BOOL pending=linked && [self pendingMove];
            b.hidden=selection;
            b.enabled=pending || (linked && [self labNest:activeRow operation:b.tag==9?5:4]!=nil);
            b.accessibilityHint=pending?@"Sync the move first":nil;
            b.alpha=pending?.6:1;
        }
        if(b.tag==11 && labCopy)b.hidden=selection || !canCheck;
        if(outlineQuery && (b.tag==9 || b.tag==10))b.hidden=YES;
        b.tintColor = UIColor.labelColor;
        b.backgroundColor = UIColor.clearColor;
        b.accessibilityTraits &= ~UIAccessibilityTraitSelected;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        uint32_t flags=[self availableHistory];
        ((UIButton *)self->bar.arrangedSubviews[7]).enabled = self->bookHandle?(flags&1)!=0:self->field.undoManager.canUndo;
        ((UIButton *)self->bar.arrangedSubviews[8]).enabled = self->bookHandle?(flags&2)!=0:self->field.undoManager.canRedo;
    });
    for (LinkPencil *chip in chips) chip.hidden = YES;
    NSUInteger n = field.textStorage.length;
    player.hidden = YES;
    playerURL = nil;
    if (!n) { [motion invalidate]; motion=nil; moving=nil; lastSource = lastStyles = nil; return; }
    NSData *src = [field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    if(!scribble && !(disabledPlugins&EmbedsOff))playerURL=PlayerAddress(src);
    player.hidden = !playerURL;
    NSMutableData *flags = [NSMutableData dataWithLength:n*2];
    uint16_t *styles = flags.mutableBytes;
    uint32_t selectionBounds[2] = {focused?r.location:UINT32_MAX,focused?NSMaxRange(r):UINT32_MAX};
    if (!blood_ios_style(src.bytes,n,previous,raw,selectionBounds,2,styles,n,disabledPlugins)) return;
    BOOL same = focused && !selection && [lastSource isEqualToData:src];
    NSMutableIndexSet *changes = [NSMutableIndexSet indexSet];
    const uint16_t *old = lastStyles.bytes;
    if (selection) for (NSUInteger i=0;i<n;i++) if (styles[i]==256 || styles[i]==2048) styles[i]=128;
    for (NSUInteger i=0;same && i<n;i++) {
        if (foldTimer.valid && styles[i]==128 && (old[i]==256 || old[i]==2048)) styles[i]=old[i];
        if ((styles[i]==128 && old[i]==256) || (styles[i]==256 && old[i]==128)) [changes addIndex:i];
    }
    if (!same || changes.count || UIAccessibilityIsReduceMotionEnabled()) {
        [motion invalidate]; motion=nil; moving=nil;
        if (changes.count && !UIAccessibilityIsReduceMotionEnabled()) {
            moving = changes;
            motionStart = CACurrentMediaTime();
            motion = [CADisplayLink displayLinkWithTarget:self selector:@selector(advanceMarkers)];
            [motion addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
        }
    }
    lastSource = src;
    lastStyles = flags;
    previous = selectionBounds[0];
    if (raw && (raw>=n || styles[raw]!=256)) raw = 0;
    if (focused && (r.location!=selectionBounds[0] || NSMaxRange(r)!=selectionBounds[1])) {
        r = NSMakeRange(selectionBounds[0],selectionBounds[1]-selectionBounds[0]);
        painting = YES;
        field.selectedRange = r;
        painting = NO;
    }
    if (selection && NSMaxRange(r)<=n) {
        unsigned active = blood_ios_active(src.bytes,n,r.location,NSMaxRange(r));
        for (int i=0;i<6;i++) if (active & (1u << i)) {
            UIView *button = bar.arrangedSubviews[i];
            button.tintColor = UIColor.systemBackgroundColor;
            button.backgroundColor = UIColor.labelColor;
            button.accessibilityTraits |= UIAccessibilityTraitSelected;
        }
    }
    painting = YES;
    RenderRuns(self,field,chips,styles);
    painting = NO;
    // Revealing a pen or folding punctuation can change the row height
    // without a textViewDidChange. Move following rows out of its way.
    if(paper && !layingOut && editorHeight && field.bounds.size.width &&
       (changes.count || field.bounds.size.height!=editorHeight || selection) &&
       MAX(RowMinimum,ceil([field sizeThatFits:CGSizeMake(field.bounds.size.width,CGFLOAT_MAX)].height))!=editorHeight)
        [self rebuildRows];
    if (motion) [self advanceMarkers];
}
static void RenderRuns(Editor *self, NodeText *field, NSMutableArray<LinkPencil *> *chips, const uint16_t *styles) {
    NSUInteger visible=0, n=field.textStorage.length;
    BOOL scribble=self->scribble;
    NSDictionary<NSString *,NSNumber *> *tagColors=self->tagColors;
    [field.textStorage beginEditing];
    CGFloat size = ReadingFont().pointSize;
    NSUInteger titleEnd=field.pageTitle?[field.text lineRangeForRange:NSMakeRange(0,0)].length:0;
    uint32_t day=titleEnd?blood_ios_day_key(self->bookHandle,self->rootKey):0;
    CGFloat titleScale=day>=10000000&&day<100000000 ? (size>24?1:1.15) : 1.4;
    NSMutableParagraphStyle *paragraph = [NSMutableParagraphStyle new];
    paragraph.minimumLineHeight = paragraph.maximumLineHeight = size*(size>24?1.26:1.5);
    if(size>24)paragraph.hyphenationFactor=1;
    for (NSUInteger i=0,j; i<n; i=j) {
        unsigned f = styles[i];
        for (j=i+1;j<n && j!=titleEnd && styles[j]==f;j++) {}
        BOOL heading=i<titleEnd;
        uint32_t policy = blood_ios_interaction(f);
        NSInteger kind = policy ? (NSInteger)(f&7) : -1;
        if (policy==4) {
            NSURL *url = [NSURL URLWithString:[field.text substringWithRange:NSMakeRange(i,j-i)]];
            f = url.host.length && !url.user && !url.password ? 64|4 : 0;
        } else if (kind>=0) f = 0;
        CGFloat points = size*blood_ios_scale(f)/100.0*(heading?titleScale:1);
        UIFont *font = [UIFont fontWithName:@"Geist-Regular" size:points] ?: [UIFont systemFontOfSize:points];
        if (f&32) font = [UIFont fontWithName:@"GeistMono-Regular" size:points] ?: [UIFont monospacedSystemFontOfSize:points weight:UIFontWeightRegular];
        else if (heading || f&(1|8192)) font = [UIFont fontWithDescriptor:[font.fontDescriptor fontDescriptorByAddingAttributes:@{ @"NSCTFontVariationAttribute":@{@(0x77676874):@(heading?650:blood_ios_weight(f))} }] size:points];
        if (scribble) font = ScriptFont(points);
        UIColor *ink = f&(256|32768) ? UIColor.secondaryLabelColor : Palette(blood_ios_ink(f,true),blood_ios_ink(f,false));
        if((field.completed||field.muted) && !field.isFirstResponder && !(f&(64|16)))ink=DetailInk();
        uint32_t tag=(f&8192)?tagColors[[field.text substringWithRange:NSMakeRange(i,j-i)].lowercaseString].unsignedIntValue:0;
        if (f&8192) ink = TagInk(tag);
        if (f&(128|512)) { font = [UIFont systemFontOfSize:0.01]; ink = UIColor.clearColor; }
        NSMutableDictionary *attrs = [@{NSFontAttributeName:font,NSForegroundColorAttributeName:ink,NSParagraphStyleAttributeName:paragraph} mutableCopy];
        if(heading){NSMutableParagraphStyle *style=[paragraph mutableCopy];style.minimumLineHeight=style.maximumLineHeight=size*titleScale*1.3;attrs[NSParagraphStyleAttributeName]=style;}
        if ((f&8192) || (kind==5 && f)) attrs[@"TokenAction"] = @((f&8192)!=0);
        if ((f&8192) && self->outlineQuery && !scribble && (FindTerm(self->outlineQuery,[field.text substringWithRange:NSMakeRange(i,j-i)],0,NULL)&1))attrs[@"FilteredTag"]=ink;
        if (f&2) attrs[NSObliquenessAttributeName] = @0.18;
        if (f&(8192|32|16)) {
            attrs[@"InlineStyle"] = @(f);
            attrs[NSBackgroundColorAttributeName] = f&16 ? Palette(blood_ios_highlight(f,true),blood_ios_highlight(f,false)) : f&8192 ? Palette(blood_ios_fill(tag,true),blood_ios_fill(tag,false)) : [ink colorWithAlphaComponent:.05];
        }
        if (f&8192) attrs[NSBaselineOffsetAttributeName] = @1;
        if (f == 1024 || f == 2048 || (kind>=0 && kind!=5)) {
            if (visible == chips.count) {
                LinkPencil *chip = [LinkPencil new];
                chip.hold = [[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(holdToken:)];
                [chip addGestureRecognizer:chip.hold];
                chip.backgroundColor = UIColor.tertiarySystemBackgroundColor;
                chip.layer.cornerRadius = 6;
                [field addSubview:chip];
                [chips addObject:chip];
            }
            LinkPencil *chip = chips[visible++];
            chip.alpha=1;
            chip.noteLink=kind==2;
            chip.fileRow=kind==1 && (!i || [field.text characterAtIndex:i-1]=='\n') && (j==n || [field.text characterAtIndex:j]=='\n');
            if(chip.fileRow){
                // Only a file on its own line can grow without covering adjacent text.
                NSMutableParagraphStyle *row=[attrs[NSParagraphStyleAttributeName] mutableCopy];
                row.minimumLineHeight=row.maximumLineHeight=MAX(50,row.minimumLineHeight);
                attrs[NSParagraphStyleAttributeName]=row;
            }
            chip.linkedRow=0;
            chip.task=0;
            chip.accessibilityValue=nil;
            chip.hold.enabled = kind==3 || kind==2;
            chip.accessibilityHint=nil;chip.accessibilityCustomActions=nil;
            [chip setAttributedTitle:nil forState:UIControlStateNormal];
            [chip setTitle:nil forState:UIControlStateNormal];
            chip.tintColor=nil;
            chip.backgroundColor = UIColor.tertiarySystemBackgroundColor;
            [chip removeTarget:self action:@selector(chooseToken:forEvent:) forControlEvents:UIControlEventTouchUpInside];
            BOOL pen = f == 2048;
            chip.tag = pen ? 10 : 6;
            chip.accessibilityLabel = pen ? @"Highlight color" : @"Edit link";
            [chip setImage:[UIImage systemImageNamed:pen ? @"highlighter" : @"pencil"] forState:UIControlStateNormal];
            [chip removeTarget:self action:@selector(command:) forControlEvents:UIControlEventTouchUpInside];
            [chip removeTarget:self action:@selector(highlightPicker:) forControlEvents:UIControlEventTouchUpInside];
            if (kind>=0) {
                chip.tag = 30+policy;
                chip.destination = NSMakeRange(i,j-i);
                NSString *source = [field.text substringWithRange:chip.destination];
                NSString *name = source;
                BOOL missing=NO;
                if (kind<2) {
                    NSUInteger start = kind ? 1 : 2;
                    NSString *label = [source substringWithRange:NSMakeRange(start,[source rangeOfString:@"]"].location-start)];
                    NSString *identifier=AttachmentID(source);
                    BOOL sample=!self->snapshotMode && [identifier isEqual:@"12345678-1234-1234-1234-123456789012.png"];
                    missing=!sample && ![self->local hasAttachment:identifier];
                    NSString *type=kind?@"File":@"Image";
                    name=label.length?[NSString stringWithFormat:@"%@ · %@",type,label]:type;
                    if(missing)name=label.length?[NSString stringWithFormat:@"Missing %@ · %@",type.lowercaseString,label]:[NSString stringWithFormat:@"Missing %@",type.lowercaseString];
                } else if (kind==2) {
                    uint32_t target=[self linkedKey:[source substringWithRange:NSMakeRange(2,source.length-4)]];
                    chip.linkedRow=target;
                    name = target ? (self->bookHandle ? [self titleForKey:target] : self->sampleTitle) : @"Missing link";
                    if(target && !self->snapshotMode && !self->scribble && [name hasPrefix:@"["]){
                        uint32_t branch[4],info[5];uint16_t raw[16384];
                        if(blood_ios_scope(self->bookHandle,target,branch,4) && blood_ios_row(self->bookHandle,branch[0],false,raw,16384,info,5)){
                            chip.task=blood_ios_task_prefix(raw,info[0]);
                            if(chip.task){
                                name=[[name substringFromIndex:MIN(name.length,chip.task&255)] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
                                if(!name.length)name=@"Untitled";
                            }
                        }
                    }
                }
                else if (kind==3) {
                    NSDateFormatter *fmt = [NSDateFormatter new];
                    fmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
                    fmt.dateFormat = @"yyyy-MM-dd";
                    fmt.timeZone = NSTimeZone.localTimeZone;
                    NSDate *date = [fmt dateFromString:[source substringWithRange:NSMakeRange(2,10)]];
                    if (!date) name = [source substringWithRange:NSMakeRange(2,10)];
                    else {
                    NSCalendar *cal = NSCalendar.currentCalendar;
                    NSInteger days = [cal components:NSCalendarUnitDay fromDate:[cal startOfDayForDate:NSDate.date] toDate:date options:0].day;
                    fmt.locale = NSLocale.currentLocale;
                    [fmt setLocalizedDateFormatFromTemplate:[cal component:NSCalendarUnitYear fromDate:date]==[cal component:NSCalendarUnitYear fromDate:NSDate.date] ? @"MMMd" : @"yMMMd"];
                    name = [fmt stringFromDate:date];
                    if (days>=-6 && days<=6) name = @[@"six days ago",@"five days ago",@"four days ago",@"three days ago",@"two days ago",@"one day ago",@"Today",@"Tomorrow",@"in two days",@"in three days",@"in four days",@"in five days",@"in six days"][days+6];
                    }
                    if (source.length==20) name = [name stringByAppendingString:[source substringWithRange:NSMakeRange(12,6)]];
                } else if (kind>=6) name = kind==6 ? @"☐" : @"☑︎";
                [chip setImage:nil forState:UIControlStateNormal];
                [chip setTitle:name forState:UIControlStateNormal];
                CGFloat chipSize=kind==2?size:kind>=6?MAX(20,size):MIN(30,MAX(15,size*.85));
                chip.titleLabel.font = [UIFont fontWithName:@"Geist-Regular" size:chipSize];
                if (scribble && kind<6) chip.titleLabel.font = ScriptFont(chipSize);
                chip.titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
                [chip setTitleColor:kind==2?Palette(0x494949,0xbbbbbb):AccentInk() forState:UIControlStateNormal];
                chip.backgroundColor = kind>=6 ? UIColor.clearColor : kind==2?Palette(0xeaeaea,0x343434):Palette(0xd1e2f9,0x1f2c3d);
                if(missing){
                    [chip setTitleColor:Palette(0x824308,0xffcf94) forState:UIControlStateNormal];
                    chip.backgroundColor=Palette(0xf8e8d3,0x463320);
                    chip.accessibilityHint=@"Show attachment options";
                }
                if(chip.fileRow){
                    chip.tintColor=chip.currentTitleColor;
                    [chip setImage:[UIImage systemImageNamed:missing?@"exclamationmark.triangle":@"doc" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:15]] forState:UIControlStateNormal];
                    [chip setTitle:[@" " stringByAppendingString:name] forState:UIControlStateNormal];
                }
                chip.accessibilityLabel = kind>=6 ? (kind==6 ? @"Mark complete" : @"Mark incomplete") : name;
                CGFloat limit=size>24?MAX(100,field.bounds.size.width-20):220;
                if(chip.fileRow)limit=MAX(44,field.bounds.size.width-18);
                chip.reservedWidth = MIN(limit,ceil([chip.currentTitle sizeWithAttributes:@{NSFontAttributeName:chip.titleLabel.font}].width)+chip.currentImage.size.width+(chip.fileRow?24:14));
                if(kind==0 && self->paper && !self->scribble && !field.isFirstResponder){chip.reservedWidth=2;chip.alpha=0;}
                if (kind==2) {
                    BOOL live=chip.linkedRow!=0;
                    chip.backgroundColor=UIColor.clearColor;
                    chip.tintColor=UIColor.secondaryLabelColor;
                    NSString *icon=chip.task?(chip.task&256?@"checkmark.square.fill":@"square"):live?@"link":@"exclamationmark.circle";
                    if(chip.task)chip.tintColor=chip.task&256?AccentInk():UIColor.secondaryLabelColor;
                    BOOL compact=live&&!chip.task&&size>24;
                    if(compact){
                        CGFloat fit=(field.bounds.size.width-26)/MAX(1,[name sizeWithAttributes:@{NSFontAttributeName:chip.titleLabel.font}].width);
                        chip.titleLabel.font=[chip.titleLabel.font fontWithSize:MAX(24,chipSize*MIN(1,fit))];
                    }
                    [chip setImage:compact?nil:[UIImage systemImageNamed:icon withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:chipSize*(chip.task?1.05:.82)]] forState:UIControlStateNormal];
                    NSString *title=compact?name:[@" " stringByAppendingString:name];
                    NSMutableAttributedString *link=[[NSMutableAttributedString alloc] initWithString:title attributes:@{NSFontAttributeName:chip.titleLabel.font,NSForegroundColorAttributeName:live?UIColor.labelColor:UIColor.secondaryLabelColor,NSUnderlineColorAttributeName:UIColor.tertiaryLabelColor}];
                    [link addAttribute:live?NSUnderlineStyleAttributeName:NSStrikethroughStyleAttributeName value:@1 range:NSMakeRange(compact?0:1,name.length)];
                    [chip setAttributedTitle:link forState:UIControlStateNormal];
                    chip.reservedWidth=MIN(MAX(24,field.bounds.size.width-12),ceil(link.size.width+chip.currentImage.size.width+4));
                    chip.accessibilityTraits=UIAccessibilityTraitLink;
                    chip.accessibilityHint=live?@"Opens note. Touch and hold for options.":@"Show link options";
                    __weak Editor *owner=self;
                    NSRange range=chip.destination;
                    chip.accessibilityCustomActions=@[[[UIAccessibilityCustomAction alloc] initWithName:@"Link options" actionHandler:^BOOL(UIAccessibilityCustomAction *action){[owner showPlugin:range];return YES;}]];
                    if(chip.task){
                        uint32_t target=chip.linkedRow;
                        chip.accessibilityValue=chip.task&256?@"Completed":@"Not completed";
                        chip.accessibilityCustomActions=[chip.accessibilityCustomActions arrayByAddingObject:[[UIAccessibilityCustomAction alloc] initWithName:chip.task&256?@"Reopen task":@"Complete task" actionHandler:^BOOL(UIAccessibilityCustomAction *a){[owner toggleLinked:target];return YES;}]];
                    }else chip.accessibilityValue=nil;
                } else chip.accessibilityTraits=UIAccessibilityTraitButton;
                if (kind>=6){
                    [chip setTitle:nil forState:UIControlStateNormal];
                    chip.tintColor=kind==6?UIColor.secondaryLabelColor:AccentInk();
                    [chip setImage:[UIImage systemImageNamed:kind==6?@"square":@"checkmark.square.fill" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:size*1.05]] forState:UIControlStateNormal];
                    chip.reservedWidth=MAX(28,size+8);
                }
                [chip addTarget:self action:@selector(chooseToken:forEvent:) forControlEvents:UIControlEventTouchUpInside];
                attrs[NSFontAttributeName] = [UIFont systemFontOfSize:0.01];
                attrs[NSForegroundColorAttributeName] = UIColor.clearColor;
            } else if (pen) {
                chip.destination = NSMakeRange(i,1);
                // Reserve real space rather than intercept taps on the next letter.
                chip.reservedWidth=46;
                chip.backgroundColor=UIColor.clearColor;
                attrs[NSKernAttributeName] = @(chip.reservedWidth);
                attrs[NSForegroundColorAttributeName] = UIColor.secondaryLabelColor;
                [chip addTarget:self action:@selector(highlightPicker:) forControlEvents:UIControlEventTouchUpInside];
            } else {
                [chip addTarget:self action:@selector(command:) forControlEvents:UIControlEventTouchUpInside];
                chip.destination = NSMakeRange(i,j-i);
                chip.backgroundColor=UIColor.clearColor;
                chip.tintColor=Palette(blood_ios_ink(64,true),blood_ios_ink(64,false));
                chip.reservedWidth=24;
                attrs[NSFontAttributeName] = [UIFont systemFontOfSize:0.01];
                attrs[NSForegroundColorAttributeName] = UIColor.clearColor;
                attrs[NSKernAttributeName] = @(chip.reservedWidth/(j-i));
                attrs[@"KeepPen"]=@YES;
                attrs[@"FoldedURL"]=@YES;
            }
        }
        if (f&4) attrs[NSUnderlineStyleAttributeName] = @1;
        if ((f&8)||field.completed) attrs[NSStrikethroughStyleAttributeName] = @1;
        if (f&16384) attrs[NSForegroundColorAttributeName] = attrs[NSBackgroundColorAttributeName] = UIColor.systemGrayColor;
        [field.textStorage setAttributes:attrs range:NSMakeRange(i,j-i)];
        if (kind>=0 && kind!=5) [field.textStorage addAttribute:NSKernAttributeName value:@(chips[visible-1].reservedWidth) range:NSMakeRange(i,1)];
        if (f&8192) {
            NSNumber *pad = @(blood_ios_inset(f,size)+1);
            if (i && [field.text characterAtIndex:i-1]!='\n') [field.textStorage addAttribute:NSKernAttributeName value:pad range:NSMakeRange(i-1,1)];
            else {
                NSMutableParagraphStyle *first = [paragraph mutableCopy];
                first.firstLineHeadIndent = pad.doubleValue;
                [field.textStorage addAttribute:NSParagraphStyleAttributeName value:first range:NSMakeRange(i,j-i)];
            }
            [field.textStorage addAttribute:NSKernAttributeName value:pad range:NSMakeRange(j-1,1)];
        }
    }
    for(NSUInteger i=0;i<visible;i++)if(chips[i].tag==10){
        NSUInteger start=chips[i].destination.location, stop=start+1;
        while(stop<n && (styles[stop]==128 || styles[stop]==256))stop++;
        if(stop<n)[field.textStorage addAttribute:@"KeepPen" value:@YES range:NSMakeRange(start,stop-start+1)];
    }
    // Reserve padding on folded punctuation without changing source offsets.
    for (NSUInteger i=0;i<n;i++) if (styles[i]==128) {
        if (([field.text characterAtIndex:i]=='*' || [field.text characterAtIndex:i]=='_' || [field.text characterAtIndex:i]=='~') &&
            ((i && (styles[i-1]&16)) || (i+1<n && (styles[i+1]&16)))) continue;
        unsigned neighbor = i && (styles[i-1]&48) ? styles[i-1] : i+1<n ? styles[i+1] : 0;
        if ((neighbor&48) && !(neighbor&8192)) {
            // TextKit ignores kerning on just the low surrogate of a color emoji.
            NSUInteger at = i;
            if (i>=2 && CFStringIsSurrogateLowCharacter([field.text characterAtIndex:i]) && [field.text characterAtIndex:i-2]=='=') at -= 2;
            [field.textStorage addAttribute:NSKernAttributeName value:@(blood_ios_inset(neighbor,size)) range:NSMakeRange(at,1)];
        }
    }
    [field.textStorage endEditing];
    // TextKit returns placeholder caret positions for runs below the initial
    // 44pt frame. Size both previews and the active outline row before placing chips.
    if (field!=self->field || (self->paper && field.bounds.size.width>0 && visible)) {
        CGSize size=[field sizeThatFits:CGSizeMake(field.bounds.size.width,CGFLOAT_MAX)];
        CGRect frame=field.frame;
        frame.size.height=MAX(44,ceil(size.height));
        field.frame=frame;
        [field.layoutManager ensureLayoutForTextContainer:field.textContainer];
        [field layoutIfNeeded];
    }
    for (NSUInteger i=0;i<visible;i++) {
        LinkPencil *chip = chips[i];
        UITextPosition *pos = [field positionFromPosition:field.beginningOfDocument offset:chip.destination.location];
        CGRect rect = [field caretRectForPosition:pos];
        CGFloat offset = chip.tag == 10 ? [@"=" sizeWithAttributes:@{NSFontAttributeName:[field.textStorage attribute:NSFontAttributeName atIndex:chip.destination.location effectiveRange:nil]}].width : 0;
        [chip placeAt:rect offset:offset];
        chip.userInteractionEnabled=field.editable || chip.linkedRow!=0;
        chip.hidden = NO;
        [field bringSubviewToFront:chip];
    }
}
- (void)presentationControllerDidDismiss:(UIPresentationController *)controller {
    if(cancelHighlight){void (^cancel)(void)=cancelHighlight;cancel();return;}
    [self confirmWeek];
    if(controller && controller==insertionCalendar)[field becomeFirstResponder];
    if(tagBackdrop && snapshotMode && local && !labCopy)
        [NSUserDefaults.standardUserDefaults setObject:tagColors forKey:[local.name stringByAppendingString:@".tagColors"]];
    [tagBackdrop removeFromSuperview];
    tagBackdrop = nil;
}
- (void)highlightPicker:(LinkPencil *)pen {
    if(self.presentedViewController || !field.editable || field.markedTextRange || pen.superview!=field || local.unsaved)return;
    NSString *source=field.text.copy;
    NSData *bytes=[source dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint32_t run[4];
    if(!blood_ios_highlight_at(bytes.bytes,source.length,pen.destination.location,run,4,disabledPlugins))return;
    NSRange token=NSMakeRange(run[0],run[2]-run[0]), prior=field.selectedRange;
    uint32_t row=activeRow,original=run[3];
    BOOL bare=run[1]==run[0]+2;
    __block uint32_t pickedColor=original;
    [field resignFirstResponder];
    if(activeRow!=row || ![field.text isEqual:source])return;
    InlineLayout *layout=(InlineLayout *)field.layoutManager;
    layout.highlightPreview=token;
    UIViewController *vc=[UIViewController new];vc.modalPresentationStyle=UIModalPresentationPageSheet;
    vc.view.backgroundColor=Palette(0xfafafa,0x232323);
    UISheetPresentationController *sheet=vc.sheetPresentationController;
    sheet.prefersGrabberVisible=YES;sheet.delegate=self;
    sheet.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"ink" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(202,ctx.maximumDetentValue);}]];
    sheet.largestUndimmedDetentIdentifier=@"ink";
    __weak Editor *owner=self;__weak UIViewController *panel=vc;
    UIControl *shield=[[UIControl alloc] initWithFrame:self.view.bounds];shield.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    [self.view addSubview:shield];
    __weak UIControl *backdrop=shield;
    // Only the layout manager sees the preview. A dismissal cannot create
    // a new version or put intermediate colors in the shared Undo history.
    void (^finish)(BOOL)=^(BOOL save){
        Editor *e=owner;if(!e || !e->cancelHighlight)return;
        e->cancelHighlight=nil;[backdrop removeFromSuperview];layout.previewFill=nil;
        [layout invalidateDisplayForCharacterRange:NSMakeRange(0,layout.textStorage.length)];
        if(e->activeRow!=row || ![e->field.text isEqual:source] || !e->field.editable || e->field.markedTextRange)return;
        [e->field becomeFirstResponder];e->field.selectedRange=prior;
        if(save && original!=pickedColor && !e->local.unsaved){
            if(pickedColor && pickedColor!=5 && bare && source.length+2>e->maxUnits){
                [e showReceipt:@"This note is too long to change the color" key:nil];return;
            }
            [e apply:10+pickedColor range:NSMakeRange(token.location,0) url:@"" label:@""];
        }
        [e revealCaret];
    };
    cancelHighlight=^{finish(NO);};
    void (^dismiss)(BOOL)=^(BOOL save){[panel dismissViewControllerAnimated:YES completion:^{finish(save);}];};
    [shield addAction:[UIAction actionWithHandler:^(UIAction *a){dismiss(NO);}] forControlEvents:UIControlEventTouchUpInside];
    UIStackView *stack=[UIStackView new];stack.axis=UILayoutConstraintAxisVertical;stack.spacing=12;
    stack.translatesAutoresizingMaskIntoConstraints=NO;[vc.view addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[[stack.topAnchor constraintEqualToAnchor:vc.view.topAnchor constant:22],[stack.leadingAnchor constraintEqualToAnchor:vc.view.leadingAnchor constant:16],[stack.trailingAnchor constraintEqualToAnchor:vc.view.trailingAnchor constant:-16]]];
    UILabel *heading=[UILabel new];heading.textAlignment=NSTextAlignmentCenter;
    heading.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;heading.adjustsFontForContentSizeCategory=YES;
    heading.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    UIButton *done=SheetAction(@"Apply highlight",@"checkmark",YES,^{dismiss(YES);});
    UIStackView *head=[[UIStackView alloc] initWithArrangedSubviews:@[SheetAction(@"Cancel",@"xmark",NO,^{dismiss(NO);}),heading,done]];
    [stack addArrangedSubview:head];
    UIStackView *colors=[UIStackView new];colors.distribution=UIStackViewDistributionFillEqually;
    [stack addArrangedSubview:colors];
    NSArray *names=@[@"None",@"Red",@"Orange",@"Yellow",@"Green",@"Blue (default)",@"Purple"];
    NSHashTable<UIButton *> *buttons=NSHashTable.weakObjectsHashTable;
    void (^choose)(uint32_t)=^(uint32_t k){
        pickedColor=k;heading.text=k==5?@"Blue (default)":[@"Highlight · " stringByAppendingString:names[k]];
        for(UIButton *item in buttons){item.selected=item.tag==k;item.accessibilityValue=item.selected?@"Current color":nil;}
        layout.previewFill=k?Palette(blood_ios_highlight(k<<10,true),blood_ios_highlight(k<<10,false)):UIColor.clearColor;
        [layout invalidateDisplayForCharacterRange:NSMakeRange(0,layout.textStorage.length)];
    };
    for(uint32_t k=1;k<=6;k++){
        UIButton *item=[UIButton buttonWithType:UIButtonTypeCustom];item.tag=k;item.accessibilityLabel=names[k];
        [item.heightAnchor constraintEqualToConstant:48].active=YES;
        UILabel *sample=[UILabel new];sample.textAlignment=NSTextAlignmentCenter;sample.font=[UIFont systemFontOfSize:19 weight:UIFontWeightSemibold];
        sample.backgroundColor=Palette(blood_ios_highlight(k<<10,true),blood_ios_highlight(k<<10,false));sample.textColor=TagInk(k==6?8:k==5?6:k);
        sample.layer.cornerRadius=10;sample.clipsToBounds=YES;sample.translatesAutoresizingMaskIntoConstraints=NO;sample.isAccessibilityElement=NO;
        [item addSubview:sample];[NSLayoutConstraint activateConstraints:@[[sample.widthAnchor constraintEqualToConstant:36],[sample.heightAnchor constraintEqualToConstant:36],[sample.centerXAnchor constraintEqualToAnchor:item.centerXAnchor],[sample.centerYAnchor constraintEqualToAnchor:item.centerYAnchor]]];
        item.configurationUpdateHandler=^(UIButton *button){sample.text=button.selected?@"✓":@"Aa";sample.layer.borderColor=sample.textColor.CGColor;sample.layer.borderWidth=button.selected?2:0;};
        [item addAction:[UIAction actionWithHandler:^(UIAction *a){choose(k);}] forControlEvents:UIControlEventTouchUpInside];
        [buttons addObject:item];[colors addArrangedSubview:item];
    }
    UIButton *remove=SheetAction(@"Remove highlight",nil,NO,^{choose(0);});
    remove.configurationUpdateHandler=^(UIButton *button){
        UIButtonConfiguration *config=UIButtonConfiguration.grayButtonConfiguration;
        config.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
        config.baseForegroundColor=UIColor.labelColor;
        config.title=@"Remove highlight";
        config.image=button.selected?[UIImage systemImageNamed:@"checkmark"]:nil;
        config.imagePadding=8;button.configuration=config;
    };
    [buttons addObject:remove];[stack addArrangedSubview:remove];
    choose(original);
    [self presentViewController:vc animated:YES completion:nil];
}
- (void)holdToken:(UILongPressGestureRecognizer *)g {
    LinkPencil *chip=(LinkPencil *)g.view;
    if (g.state == UIGestureRecognizerStateBegan) [self showPlugin:chip.destination];
}
- (void)showPlugin:(NSRange)r {
    if (self.presentedViewController || field.markedTextRange || NSMaxRange(r)>field.text.length) return;
    NSString *snapshot = field.text.copy;
    NSData *src = [snapshot dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSMutableData *out = [NSMutableData dataWithLength:2*(r.length+2048)];
    uint32_t info[3];
    uint32_t intent = blood_ios_intent(src.bytes,snapshot.length,r.location,NSMaxRange(r),0,src.bytes,0,out.mutableBytes,r.length,info,3,disabledPlugins);
    if (!intent || (!field.editable && intent!=3 && intent!=2) || (scribble && (intent==3 || intent==2))) return;
    NSString *key = [[NSString alloc] initWithCharacters:out.bytes length:info[2]];
    [field resignFirstResponder];
    UIViewController *vc = [UIViewController new];
    vc.modalPresentationStyle = UIModalPresentationPageSheet;
    UISheetPresentationController *sheet = vc.sheetPresentationController;
    sheet.prefersGrabberVisible = YES;
    BOOL picture = intent==3 && [key hasPrefix:@"!"];
    BOOL file = intent==3 && !picture;
    uint32_t target=intent==7?[self linkedKey:key]:0;
    BOOL resolved=target!=0;
    NSString *linkedTitle=resolved && bookHandle?[self titleForKey:target]:sampleTitle;
    NSString *linkedBody=@"Tripod, binoculars, red flashlight.";
    BOOL canRename=YES;
    NSString *prefix=@"";
    if (resolved && bookHandle) {
        uint32_t branch[4],info[5]; uint16_t buf[16384];
        if(!blood_ios_scope(bookHandle,target,branch,4) || !blood_ios_row(bookHandle,branch[0],false,buf,16384,info,5))return;
        NSString *original=[[NSString alloc] initWithCharacters:buf length:info[0]];
        NSString *first=[original componentsSeparatedByString:@"\n"].firstObject;
        canRename=!snapshotMode && target!=activeRow && !scribble && !local.locked && !blood_ios_day_key(bookHandle,target) && linkedTitle.length<=2048 && (!first.length || [first isEqualToString:linkedTitle]);
        NSUInteger skip=blood_ios_task_prefix(buf,info[0])&255;
        if(canRename){prefix=[first substringToIndex:skip];linkedTitle=[first substringFromIndex:skip];}
        NSMutableArray *children=[NSMutableArray array];
        for(uint32_t i=branch[0]+1;!scribble && i<branch[1] && children.count<3;i++) {
            if(!blood_ios_row(bookHandle,i,true,buf,16384,info,5))break;
            [children addObject:QuickAddPreview([[NSString alloc] initWithCharacters:buf length:info[0]],72)];
        }
        linkedBody=children.count?[children componentsJoinedByString:@" · "]:@"";
    }
    BOOL canOpenDay=intent==1 && bookHandle && !labCopy && !(disabledPlugins&DailyOff);
    BOOL filterTag=intent==2 && snapshotMode && local && !labCopy && !anchorKey && !emptyDay;
    CGFloat height = intent==1 ? 584 : intent==2 ? (filterTag?264:212) : picture ? (field.editable?610:368) : intent==6 ? 258 : intent==7 ? (resolved ? (bookHandle ? 344 : 276) : 246) : 280;
    sheet.detents = @[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"plugin" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(height,ctx.maximumDetentValue);}]];
    UIStackView *stack = [UIStackView new];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 14;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    UIScrollView *body=[[UIScrollView alloc] initWithFrame:vc.view.bounds];
    if(picture)body.backgroundColor=Palette(0xeeeeee,0x242424);
    if(intent==2)body.backgroundColor=Palette(0xfafafa,0x232323);
    body.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    [vc.view addSubview:body];[body addSubview:stack];
    UILayoutGuide *content=body.contentLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[[stack.topAnchor constraintEqualToAnchor:content.topAnchor constant:22],[stack.leadingAnchor constraintEqualToAnchor:content.leadingAnchor constant:20],[stack.trailingAnchor constraintEqualToAnchor:content.trailingAnchor constant:-20],[stack.bottomAnchor constraintEqualToAnchor:content.bottomAnchor constant:-12],[stack.widthAnchor constraintEqualToAnchor:body.frameLayoutGuide.widthAnchor constant:-40]]];
    __weak UIViewController *panel = vc;
    __weak Editor *owner = self;
    void (^close)(void) = ^{
        [owner presentationControllerDidDismiss:panel.presentationController];
        [panel dismissViewControllerAnimated:YES completion:nil];
    };
    uint32_t selectedRow=activeRow;
    UILabel *problem=[UILabel new];problem.numberOfLines=0;problem.hidden=YES;
    problem.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];problem.textColor=UIColor.systemRedColor;
    void (^change)(uint32_t,NSString *) = ^(uint32_t action, NSString *arg){
        Editor *current=owner;
        if(!current || selectedRow!=current->activeRow || !current->field.editable || current->field.markedTextRange || ![snapshot isEqual:current->field.text]){
            problem.text=@"The note changed. Copy your draft and reopen the attachment.";problem.hidden=NO;
            UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,problem.text);return;
        }
        [panel dismissViewControllerAnimated:YES completion:^{
            Editor *e = owner;
            if (!e || selectedRow!=e->activeRow || !e->field.editable || e->field.markedTextRange || ![snapshot isEqualToString:e->field.text]) return;
            NSData *input = [arg dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
            uint32_t plan[3];
            if (blood_ios_intent(src.bytes,snapshot.length,r.location,NSMaxRange(r),action,input.bytes,arg.length,out.mutableBytes,out.length/2,plan,3,e->disabledPlugins)!=action) return;
            NSString *value = [[NSString alloc] initWithCharacters:out.bytes length:plan[2]];
            if ([value isEqualToString:[snapshot substringWithRange:r]]) return;
            NodeText *v = e->field;
            if(intent!=3)[v becomeFirstResponder];
            [v.undoManager beginUndoGrouping];
            v.selectedRange = NSMakeRange(plan[0],plan[1]);
            e->attachmentAction=intent==3;
            if (value.length) [v insertText:value]; else [v deleteBackward];
            [e storeRow];e->attachmentAction=NO;
            NSUInteger caret=plan[0]+plan[2];
            if(action==4 && caret<v.text.length && [v.text characterAtIndex:caret]==' ')caret++;
            if(caret<=v.text.length)v.selectedRange = NSMakeRange(caret,0);
            [v.undoManager endUndoGrouping];
            [e refresh];
            if(intent==3)[e rebuildRows];
            if(intent==3 && action==5 && ![snapshot isEqual:v.text] && !e->local.unsaved)
                [e showReceipt:file?@"File removed from note":@"Image removed from note" key:nil action:RemovedAttachment];
        }];
    };
    UILabel *heading = [UILabel new];
    heading.font = [UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    heading.textAlignment = NSTextAlignmentCenter;
    heading.text = @"Date";
    if (intent==2) {
        heading.text=key;heading.lineBreakMode=NSLineBreakByTruncatingMiddle;
        heading.maximumContentSizeCategory=UIContentSizeCategoryAccessibilityMedium;
        heading.adjustsFontForContentSizeCategory=YES;
        heading.showsLargeContentViewer=YES;heading.largeContentTitle=key;
        [heading addInteraction:[UILargeContentViewerInteraction new]];
    }
    if (intent==6) heading.text = @"Bible passage";
    if (intent==7) heading.text = resolved ? @"Linked note" : @"Missing link";
    if (intent==3) {
        NSUInteger start = [key hasPrefix:@"!"] ? 2 : 1;
        heading.text = [key substringWithRange:NSMakeRange(start,[key rangeOfString:@"]"].location-start)];
    }
    if (!heading.text.length) heading.text = picture?@"Image":@"Attachment";
    UIStackView *header = [UIStackView new];
    header.spacing = 8;
    UIButton *dismiss=SheetAction(@"Close",@"xmark",NO,close);
    [header addArrangedSubview:dismiss];
    [header addArrangedSubview:heading];
    [stack addArrangedSubview:header];
    UIButton *selectLink=nil;
    if (intent!=2 && !file && field.editable) {
        UIButton *select=SheetAction(@"Select Markdown",intent==7||intent==1?nil:@"text.cursor",NO,^{
            [panel dismissViewControllerAnimated:YES completion:^{
                Editor *e = owner;
                if (!e || ![snapshot isEqualToString:e->field.text]) return;
                [e->field becomeFirstResponder];
                e->field.selectedRange = r;
            }];
        });
        if(intent==7 || intent==1)selectLink=select;else [header addArrangedSubview:select];
    }
    if (intent==2 || intent==7) {
        UIView *space = [UIView new];
        [space.widthAnchor constraintEqualToConstant:44].active = YES;
        [header addArrangedSubview:space];
    }
    if (intent==6 || intent==7) {
        UILabel *detail = [UILabel new];
        detail.font = [UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
        detail.textColor = UIColor.secondaryLabelColor;
        detail.numberOfLines = 2;
        if (intent==7 && !resolved) {
            detail.text = @"This note isn’t in this outline. Its link is still intact.";
            [stack addArrangedSubview:detail];
            if(bookHandle && !local.locked){
                UIButton *remove=SheetAction(@"Remove link",nil,NO,^{if(![owner linkedKey:key])change(5,@"");});
                remove.tintColor=UIColor.systemRedColor;
                [stack addArrangedSubview:remove];
            }
        } else {
            UITextField *input = [UITextField new];
            input.borderStyle = UITextBorderStyleRoundedRect;
            if(resolved)input.backgroundColor=UIColor.tertiarySystemFillColor;
            input.text = resolved ? linkedTitle : key;
            if(resolved)input.placeholder=@"Untitled";
            input.accessibilityLabel = resolved ? @"Original note title" : @"Passage";
            input.autocorrectionType = UITextAutocorrectionTypeNo;
            input.smartDashesType = UITextSmartDashesTypeNo;
            input.clearButtonMode = UITextFieldViewModeWhileEditing;
            [stack addArrangedSubview:input];
            [stack addArrangedSubview:detail];
            __weak UITextField *entry = input;
            NSString *(^draft)(void) = ^{return [entry.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];};
            UIButton *save = SheetAction(resolved ? @"Rename original note" : @"Save passage",nil,YES,^{
                if (entry.markedTextRange) return;
                if (!resolved) { change(8,draft()); return; }
                Editor *e = owner;
                if (!e || !canRename || [e linkedKey:key]!=target || ![snapshot isEqual:e->field.text]) return;
                if ([draft() isEqual:linkedTitle]) { close(); return; }
                if (draft().length) {
                    if (e->bookHandle) {
                        NSData *data = [[prefix stringByAppendingString:draft()] dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
                        uint32_t positions[4]={0};
                        if (!blood_ios_edit(e->bookHandle,target,6,data.bytes,data.length/2,positions,4)) {
                            detail.hidden = NO;
                            detail.text = @"Can’t use this title. Open the note to edit it.";
                            return;
                        }
                        [e saveOutline];
                    } else { e->sampleTitle = draft().copy; }
                    [e rebuildRows];
                    [e refresh];
                }
                close();
            });
            [stack addArrangedSubview:save];
            if (resolved && bookHandle) {
                if (!canRename) { input.enabled = NO; save.hidden = YES; }
                [stack addArrangedSubview:SheetAction(@"Open note",nil,NO,^{
                    [panel dismissViewControllerAnimated:YES completion:^{ [owner openBranch:target query:nil here:NO]; }];
                })];
            }
            __block NSURL *route = nil;
            UIButton *open = nil;
            if (!resolved) {
                open = SheetAction(@"Open in Route Bible",nil,NO,^{
                    if (route) [UIApplication.sharedApplication openURL:route options:@{} completionHandler:nil];
                });
                [stack addArrangedSubview:open];
            }
            [input addAction:[UIAction actionWithHandler:^(UIAction *a){
                NSString *value = draft();
                if (resolved) {
                    save.enabled = canRename && value.length>0 && value.length<=2048 && ![value isEqual:linkedTitle];
                    save.hidden = !canRename || [value isEqual:linkedTitle];
                    selectLink.hidden = !save.hidden;
                    detail.text = !canRename?@"Open the note to edit its title.":(!value.length || value.length>2048) ? @"Use 1 to 2,048 characters." : save.hidden?linkedBody:@"Changes the title everywhere this note is linked.";
                    detail.hidden = !detail.text.length;
                } else {
                    NSData *units = [value dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
                    uint8_t buf[128];
                    uint32_t n = value.length && value.length<=2048 ? blood_ios_passage(units.bytes,value.length,buf,sizeof buf) : 0;
                    NSString *href = [[NSString alloc] initWithBytes:buf length:n encoding:NSUTF8StringEncoding];
                    route = [href hasPrefix:@"https://route.bible/"] ? [NSURL URLWithString:href] : nil;
                    save.enabled = open.enabled = route!=nil;
                    detail.text = route ? @"Chapter, verse or range" : @"Enter a valid passage, like John 3:16-18.";
                }
            }] forControlEvents:UIControlEventEditingChanged];
            [input sendActionsForControlEvents:UIControlEventEditingChanged];
        }
        if(selectLink)[stack addArrangedSubview:selectLink];
    } else if (intent==1) {
        NSDateFormatter *fmt = [NSDateFormatter new];
        fmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        fmt.dateFormat = @"yyyy-MM-dd";
        NSDate *date = [fmt dateFromString:key];
        if (!date) return;
        NSString *time=r.length==20?[snapshot substringWithRange:NSMakeRange(r.location+13,5)]:nil;
        heading.numberOfLines=2;
        NSString *title=bookHandle?[self titleForKey:activeRow]:nil;
        NSString *name=QuickAddPreview([title stringByReplacingOccurrencesOfString:time?[key stringByAppendingFormat:@" %@",time]:key withString:@""],46);
        heading.text=@"Change date";
        if(name.length && !scribble){
            UILabel *note=[UILabel new];note.text=name;note.textAlignment=NSTextAlignmentCenter;
            note.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];[stack addArrangedSubview:note];
        }
        UILabel *day=[UILabel new];day.numberOfLines=0;day.textAlignment=NSTextAlignmentCenter;
        day.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];day.textColor=UIColor.secondaryLabelColor;
        [stack addArrangedSubview:day];
        UIDatePicker *picker=[UIDatePicker new];
        picker.datePickerMode=UIDatePickerModeDate;picker.preferredDatePickerStyle=UIDatePickerStyleInline;
        picker.calendar=fmt.calendar;picker.date=date;
        [stack addArrangedSubview:picker];
        __weak UIDatePicker *selected=picker;
        UIButton *save=SheetAction(@"Save date",@"checkmark",YES,^{change(4,[fmt stringFromDate:selected.date]);});
        [header addArrangedSubview:save];
        UIStackView *actions=[UIStackView new];actions.spacing=10;actions.axis=UILayoutConstraintAxisVertical;
        if(canOpenDay){
            BOOL exists=blood_ios_day(bookHandle,[self calendarKey:date],0)!=0;
            [actions addArrangedSubview:SheetAction(exists?@"Open daily note":@"Add a note for this day",nil,NO,^{
                [panel dismissViewControllerAnimated:YES completion:^{[owner openDate:date];}];
            })];
        }
        [actions addArrangedSubview:selectLink];[stack addArrangedSubview:actions];
        [picker addAction:[UIAction actionWithHandler:^(UIAction *a){
            NSDate *value=((UIDatePicker *)a.sender).date;
            NSString *label=[NSDateFormatter localizedStringFromDate:value dateStyle:NSDateFormatterFullStyle timeStyle:NSDateFormatterNoStyle];
            day.text=time?[label stringByAppendingFormat:@" · %@",time]:label;
            save.enabled=![[fmt stringFromDate:value] isEqual:key];
            actions.hidden=save.enabled;
        }] forControlEvents:UIControlEventValueChanged];
        [picker sendActionsForControlEvents:UIControlEventValueChanged];
    } else if (intent==2) {
        // A dimmed preview makes every swatch look darker than its saved ink.
        sheet.largestUndimmedDetentIdentifier = @"plugin";
        sheet.delegate = self;
        tagBackdrop = [[UIControl alloc] initWithFrame:self.view.bounds];
        tagBackdrop.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
        [tagBackdrop addAction:[UIAction actionWithHandler:^(UIAction *a){close();}] forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:tagBackdrop];
        void (^surface)(UIButton *)=^(UIButton *button){
            UIButtonConfiguration *style=UIButtonConfiguration.filledButtonConfiguration;
            style.image=button.configuration.image;style.title=button.configuration.title;
            style.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
            style.baseBackgroundColor=Palette(0xececec,0x404040);style.baseForegroundColor=UIColor.labelColor;
            button.configuration=style;
        };
        surface(dismiss);
        if(filterTag){
            BOOL remove=FindTerm(outlineQuery,key,0,NULL)&1;
            NSString *query=nil;
            FindTerm(outlineQuery,key,remove?3:1,&query);
            UIButton *filter=SheetAction(!query?@"Filter exceeds 512 characters":remove?@"Remove from filter":outlineQuery?@"Add to filter":@"Filter by this tag",nil,NO,^{
                Editor *e=owner;if(!e || e->field.markedTextRange || selectedRow!=e->activeRow || ![snapshot isEqual:e->field.text])return;
                [e presentationControllerDidDismiss:panel.presentationController];
                [panel dismissViewControllerAnimated:YES completion:^{
                    if(!query.length){[e goBack];return;}
                    NSData *text=[query dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
                    uint32_t indices[2]={0};
                    uint32_t count=blood_ios_find_view(e->bookHandle,e->rootKey,text.bytes,text.length/2,!e->hideCompleted,indices,2);
                    uint32_t skip=count && e->rootKey && indices[0]==e->scope[0];
                    uint32_t first=count>skip?((const uint32_t *)e->rowIndex.bytes)[4*indices[skip]]:0;
                    [e showFilter:query scoped:YES first:first];
                }];
            });
            filter.enabled=query!=nil;
            surface(filter);
            [stack addArrangedSubview:filter];
        }
        NSArray *names = @[@"No color",@"Red",@"Orange",@"Yellow",@"Green",@"Teal",@"Blue",@"Indigo",@"Purple",@"Pink"];
        NSHashTable<UIButton *> *swatches = NSHashTable.weakObjectsHashTable;
        UIStackView *row = nil;
        for (NSInteger k=0;k<10;k++) {
            if (k%5==0) {
                row = [UIStackView new];
                row.distribution = UIStackViewDistributionFillEqually;
                [stack addArrangedSubview:row];
            }
            UIButton *color = [UIButton buttonWithType:UIButtonTypeCustom];
            [swatches addObject:color];
            color.tag = k;
            color.accessibilityLabel = names[k];
            color.tintColor = TagInk((uint32_t)k);
            [color.heightAnchor constraintEqualToConstant:48].active = YES;
            [color addAction:[UIAction actionWithHandler:^(UIAction *a){
                Editor *e = owner;
                if (!e) return;
                if(k)e->tagColors[key.lowercaseString]=@(k);else [e->tagColors removeObjectForKey:key.lowercaseString];
                [e refresh];[e rebuildRows];
                [[UISelectionFeedbackGenerator new] selectionChanged];
                for (UIButton *swatch in swatches) swatch.selected = swatch.tag==k;
            }] forControlEvents:UIControlEventTouchUpInside];
            // The swatch previews the actual chip, while the entire 48pt cell is tappable.
            UILabel *sample=[UILabel new];sample.translatesAutoresizingMaskIntoConstraints=NO;
            sample.isAccessibilityElement=NO;sample.textAlignment=NSTextAlignmentCenter;
            sample.font=[UIFont systemFontOfSize:20 weight:UIFontWeightSemibold];sample.textColor=color.tintColor;
            sample.backgroundColor=k?Palette(blood_ios_fill(k,true),blood_ios_fill(k,false)):UIColor.clearColor;
            sample.layer.cornerRadius=18;sample.clipsToBounds=YES;
            [color addSubview:sample];
            [NSLayoutConstraint activateConstraints:@[[sample.widthAnchor constraintEqualToConstant:36],[sample.heightAnchor constraintEqualToConstant:36],[sample.centerXAnchor constraintEqualToAnchor:color.centerXAnchor],[sample.centerYAnchor constraintEqualToAnchor:color.centerYAnchor]]];
            color.configurationUpdateHandler=^(UIButton *button){
                button.accessibilityValue=button.selected?@"Current color":nil;
                sample.text=!k?@"╱":button.selected?@"✓":@"#";
                sample.layer.borderWidth=button.selected?2:1;
                sample.layer.borderColor=[button.tintColor colorWithAlphaComponent:button.selected?1:.28].CGColor;
            };
            color.selected = tagColors[key.lowercaseString].integerValue==k;
            [color setNeedsUpdateConfiguration];
            [row addArrangedSubview:color];
        }
    } else {
        NSString *identifier=AttachmentID(key);
        NSData *bytes=[local attachment:identifier];
        BOOL trailImage = !snapshotMode && picture && [identifier isEqual:@"12345678-1234-1234-1234-123456789012.png"];
        UIImage *previewImage=trailImage?[UIImage imageNamed:@"map.png"]:picture?ImagePreview(bytes,identifier.pathExtension,NULL):nil;
        UIImageView *image = nil;
        if (previewImage) {
            image = [[UIImageView alloc] initWithImage:previewImage];
            image.contentMode = UIViewContentModeScaleAspectFit;
            image.clipsToBounds = YES;
            image.layer.cornerRadius = 18;
            [image.heightAnchor constraintEqualToConstant:150].active = YES;
            [stack addArrangedSubview:image];
        }
        UILabel *detail = [UILabel new];
        detail.text = @"This outline contains a reference only. The file isn’t available here.";
        detail.numberOfLines=0;
        detail.textColor = UIColor.secondaryLabelColor;
        detail.font = [UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
        detail.textAlignment = NSTextAlignmentCenter;
        UIButton *remove = ImageAction(@"Remove from note",@"minus.circle",^{ change(5,@""); });
        UIButton *replaceButton=nil;
        if(field.editable && local && !labCopy && !local.locked && !local.unsaved && !scribble && !previewImage){
            replaceButton=SheetAction(picture?@"Choose image…":@"Replace file…",nil,YES,^{
                [panel dismissViewControllerAnimated:YES completion:^{
                    Editor *e=owner;
                    if(e && e->activeRow==selectedRow && [snapshot isEqual:e->field.text])[e chooseAttachmentReplacing:r];
                }];
            });
        }
        if(file){
            uint32_t gates=disabledPlugins;
            NSString *(^part)(uint32_t,NSString *)=^NSString *(uint32_t request,NSString *draft){
                NSData *data=[draft dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
                uint32_t result[3];
                if(blood_ios_intent(src.bytes,snapshot.length,r.location,NSMaxRange(r),request,data.bytes?:src.bytes,draft.length,out.mutableBytes,out.length/2,result,3,gates)!=request)return nil;
                return [[NSString alloc] initWithCharacters:out.bytes length:result[2]];
            };
            NSString *base=part(11,@""),*suffix=part(12,@"");
            if(!base || !suffix.length)return;
            heading.numberOfLines=2;heading.lineBreakMode=NSLineBreakByTruncatingMiddle;
            NSString *filename=[base stringByAppendingString:suffix];
            heading.text=filename;
            long long length=[[key componentsSeparatedByString:@"\""][1] longLongValue];
            BOOL available=bytes.length && bytes.length==length && [identifier.pathExtension isEqual:filename.pathExtension.lowercaseString];
            NSString *size=[NSByteCountFormatter stringFromByteCount:length countStyle:NSByteCountFormatterCountStyleFile];
            detail.text=[size stringByAppendingString:available?@" · On this device. Choose Include available files when backing up.":@" · Download unavailable. This copy contains only the file name."];
            [stack addArrangedSubview:detail];
            UIButton *share=nil,*openFile=nil;
            if(available){
                UTType *type=[UTType typeWithFilenameExtension:identifier.pathExtension];
                if([type conformsToType:UTTypeText] || [type conformsToType:UTTypePDF] || [type conformsToType:UTTypeImage] || [type conformsToType:UTTypeAudiovisualContent] || [@[@"doc",@"docx",@"xls",@"xlsx",@"ppt",@"pptx",@"pages",@"numbers",@"key"] containsObject:identifier.pathExtension]){
                    openFile=SheetAction(@"Open file",nil,YES,^{
                        [panel dismissViewControllerAnimated:YES completion:^{[owner openBytes:bytes named:filename];}];
                    });
                    [stack addArrangedSubview:openFile];
                }
                share=SheetAction(@"Share or save file…",nil,!openFile,^{
                    [panel dismissViewControllerAnimated:YES completion:^{[owner shareBytes:bytes named:filename];}];
                });
                [stack addArrangedSubview:share];
                CGFloat fit=openFile?398:338;
                sheet.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"file" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(fit,ctx.maximumDetentValue);}]];
            }
            else if(replaceButton){
                detail.text=@"This file is missing. Choose a file up to 10 MB to replace it in this note and its mirrors.";
                [stack addArrangedSubview:replaceButton];
                sheet.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"replace" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(350,ctx.maximumDetentValue);}]];
            }
            UITextField *name=[UITextField new];
            name.text=base;name.placeholder=@"File name";name.accessibilityLabel=@"File name";
            name.accessibilityHint=[@"Rename without changing the extension " stringByAppendingString:suffix];
            name.autocorrectionType=UITextAutocorrectionTypeNo;name.autocapitalizationType=UITextAutocapitalizationTypeNone;
            name.smartDashesType=UITextSmartDashesTypeNo;name.smartQuotesType=UITextSmartQuotesTypeNo;
            name.returnKeyType=UIReturnKeyDone;
            name.borderStyle=UITextBorderStyleRoundedRect;
            [name.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
            UILabel *ext=[UILabel new];ext.text=suffix;ext.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];ext.textColor=UIColor.secondaryLabelColor;
            [ext setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
            UIStackView *line=[[UIStackView alloc] initWithArrangedSubviews:@[name,ext]];line.spacing=6;
            [stack addArrangedSubview:line];line.hidden=YES;
            __weak UITextField *input=name;
            UIButton *save=SheetAction(@"Save name",@"checkmark",YES,^{if(!input.markedTextRange)change(10,input.text);});
            [header addArrangedSubview:save];save.enabled=NO;save.alpha=0;
            BOOL shared=activeMirror || (snapshotMode && blood_ios_occurrences(bookHandle,activeRow)>1);
            UIButton *rename=ImageAction(@"Rename",@"pencil",^{
                openFile.hidden=share.hidden=replaceButton.hidden=YES;
                heading.text=@"Rename file";remove.hidden=YES;save.alpha=1;line.hidden=NO;
                detail.text=shared?@"Changes the name in this note and its mirrors. Other copies keep their names.":@"Changes the name in this note only. Other copies keep their names.";
                [input becomeFirstResponder];[input selectAll:nil];
            });
            [rename addAction:[UIAction actionWithHandler:^(UIAction *a){((UIButton *)a.sender).hidden=YES;}] forControlEvents:UIControlEventTouchUpInside];
            if(field.editable)[stack addArrangedSubview:rename];[stack addArrangedSubview:problem];
            [name addAction:[UIAction actionWithHandler:^(UIAction *a){
                NSString *draft=[input.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
                BOOL dirty=![base isEqual:draft];
                panel.modalInPresentation=dirty;
                save.enabled=NO;
                problem.hidden=YES;
                if(input.markedTextRange)return;
                NSString *token=dirty && draft.length<=300?part(10,draft):nil;
                BOOL tooLong=token && snapshot.length-r.length+token.length>16384;
                save.enabled=token && !tooLong;
                problem.hidden=!dirty || save.enabled;
                problem.text=tooLong?@"This name would make the note too long.":[draft containsString:@"/"]?@"Names can’t include /.":draft.length?@"Use a shorter name without special characters.":@"Enter a file name.";
            }] forControlEvents:UIControlEventEditingChanged];
            [name addAction:[UIAction actionWithHandler:^(UIAction *a){if(save.enabled)[save sendActionsForControlEvents:UIControlEventTouchUpInside];}] forControlEvents:UIControlEventEditingDidEndOnExit];
        }
        if (picture) {
            [stack addArrangedSubview:detail];[stack addArrangedSubview:problem];
            NSString *width=ImageWidth(key);
            NSString *alt=[key substringWithRange:NSMakeRange(2,[key rangeOfString:@"]"].location-2)];
            heading.lineBreakMode=NSLineBreakByTruncatingTail;
            image.isAccessibilityElement=YES;image.accessibilityLabel=alt.length?alt:@"Image preview";
            BOOL thumbnail=[width isEqual:@"thumbnail"];
            detail.text=image?(thumbnail?@"Thumbnail":[@"Outline width · " stringByAppendingString:width]):@"This image isn’t available in this copy.";
            if(image && !trailImage)detail.text=[detail.text stringByAppendingString:@"\nOn this device. You can include it in a backup."];
            __weak UIStackView *controls=stack;
            if(!image){
                BOOL replace=replaceButton!=nil;
                NSUInteger ordinal=1;
                for(UIView *v in field.subviews)if([v isKindOfClass:LinkPencil.class] && !v.hidden){
                    NSRange prior=((LinkPencil *)v).destination;
                    if(prior.location<r.location && NSMaxRange(prior)<=snapshot.length && [[snapshot substringWithRange:prior] hasPrefix:@"!["])ordinal++;
                }
                heading.text=[NSString stringWithFormat:@"Image %lu · Unavailable",(unsigned long)ordinal];
                if(replace)detail.text=[NSString stringWithFormat:@"%@Choose a picture up to 10 MB. This replaces it in the note and its mirrors.",alt.length?[alt stringByAppendingString:@"\n"]:@""];
                CGFloat fit=replace?(alt.length?352:326):210;
                sheet.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"missing" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(fit,ctx.maximumDetentValue);}]];
                if(replace)[stack addArrangedSubview:replaceButton];
            } else if(field.editable){
                [stack addArrangedSubview:ImageAction(@"Resize",@"arrow.up.left.and.arrow.down.right",^{
                    heading.text=@"Resize image";
                    for(UIView *v in controls.arrangedSubviews)if(v!=header && v!=image && v!=problem && v!=detail)v.hidden=YES;
                    header.arrangedSubviews.lastObject.hidden=YES;
                    UISheetPresentationController *resize=panel.sheetPresentationController;
                    [resize animateChanges:^{resize.detents=@[[UISheetPresentationControllerDetent customDetentWithIdentifier:@"resize" resolver:^CGFloat(id<UISheetPresentationControllerDetentResolutionContext> ctx){return MIN(370,ctx.maximumDetentValue);}]];}];
                    UISlider *slider=[UISlider new];slider.minimumValue=10;slider.maximumValue=100;
                    slider.value=thumbnail?60:width.floatValue;slider.accessibilityLabel=@"Outline width";
                    [slider.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
                    [controls addArrangedSubview:slider];
                    __block NSString *draft=thumbnail?@"60%":width;
                    UIButton *save=SheetAction(@"Save size",@"checkmark",YES,^{change(9,draft);});
                    [header addArrangedSubview:save];
                    void (^preview)(void)=^{
                        detail.text=[@"Outline width · " stringByAppendingString:draft];
                        Editor *e=owner;if(!e)return;
                        CGFloat available=e->paper.bounds.size.width-e->field.frame.origin.x-e->field.textContainerInset.left-e->field.textContainer.lineFragmentPadding-16;
                        CGFloat aspect=image.image.size.width/MAX(1,image.image.size.height);
                        CGFloat natural=MIN(image.bounds.size.width,150*aspect);
                        // The floating iOS sheet scales its whole content, including the preview.
                        CGFloat displayed=[controls convertRect:CGRectMake(0,0,natural,1) toView:nil].size.width;
                        CGFloat scale=MIN(1,available/MAX(1,displayed))*draft.doubleValue/100;
                        if(available*draft.doubleValue/100>420*aspect)detail.text=[detail.text stringByAppendingString:@" · Height limited in outline"];
                        image.transform=CGAffineTransformMakeScale(scale,scale);
                        save.enabled=![width isEqual:draft];
                    };
                    slider.accessibilityValue=draft;preview();
                    [slider addAction:[UIAction actionWithHandler:^(UIAction *a){
                        UISlider *s=a.sender;s.value=roundf(s.value/5)*5;
                        draft=[NSString stringWithFormat:@"%.0f%%",s.value];s.accessibilityValue=draft;preview();
                    }] forControlEvents:UIControlEventValueChanged];
                })];
                [stack addArrangedSubview:ImageAction(thumbnail?@"Show inline":@"Show thumbnail",@"photo",^{change(9,thumbnail?@"60%":@"thumbnail");})];
            }
            if(field.editable){
                UIButton *editAlt=ImageAction(@"Edit alt text",@"textformat",^{
                    heading.text=@"Edit alt text";
                    for(UIView *v in controls.arrangedSubviews)if(v!=header && v!=image && v!=problem)v.hidden=YES;
                    header.arrangedSubviews.lastObject.hidden=YES;
                    image.transform=CGAffineTransformIdentity;
                    UITextField *description=[UITextField new];description.text=alt;
                    description.accessibilityLabel=@"Alt text";description.placeholder=@"Describe this image";
                    description.borderStyle=UITextBorderStyleRoundedRect;description.returnKeyType=UIReturnKeyDone;
                    [description.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
                    [controls insertArrangedSubview:description atIndex:image?2:1];
                    __weak UITextField *input=description;
                    UIButton *save=SheetAction(@"Save alt text",@"checkmark",YES,^{if(!input.markedTextRange)change(13,input.text);});
                    save.enabled=NO;[header addArrangedSubview:save];
                    [description addAction:[UIAction actionWithHandler:^(UIAction *a){
                        NSString *draft=input.text;
                        panel.modalInPresentation=![draft isEqual:alt];
                        BOOL bracket=[draft rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"[]\r\n"]].location!=NSNotFound;
                        problem.text=bracket?@"Leave out square brackets and line breaks.":draft.length>300?@"Use up to 300 characters.":snapshot.length-alt.length+draft.length>16384?@"This description makes the note too long.":nil;
                        problem.hidden=!problem.text.length;save.enabled=panel.modalInPresentation && problem.hidden && !input.markedTextRange;
                    }] forControlEvents:UIControlEventEditingChanged];
                    [description addAction:[UIAction actionWithHandler:^(UIAction *a){if(save.enabled)[save sendActionsForControlEvents:UIControlEventTouchUpInside];}] forControlEvents:UIControlEventEditingDidEndOnExit];
                    [description becomeFirstResponder];[description selectAll:nil];
                });
                [stack addArrangedSubview:editAlt];
            }
            if(image && !trailImage)[stack addArrangedSubview:ImageAction(@"Share or save image…",@"square.and.arrow.up",^{
                [panel dismissViewControllerAnimated:YES completion:^{[owner shareBytes:bytes named:ImageName(alt,identifier.pathExtension)];}];
            })];
        }
        UIButtonConfiguration *destructive = remove.configuration;
        destructive.baseForegroundColor = UIColor.systemRedColor;
        remove.tintColor=UIColor.systemRedColor;
        remove.configuration = destructive;
        if(field.editable)[stack addArrangedSubview:remove];
    }
    [self presentViewController:vc animated:YES completion:nil];
}
- (void)toggleLinked:(uint32_t)target {
    if(!target || snapshotMode || local.locked || field.markedTextRange)return;
    [self storeRow];
    NSRange r=field.selectedRange;
    if(!blood_ios_toggle_task(bookHandle,target,activeRow,r.location,NSMaxRange(r)))return;
    [self saveOutline];
    if(hideCompleted){
        NSData *before=projection;[self indexRows];
        if(![visibleKeys containsObject:@(activeRow)]){[self restoreVisibleEditor:before];return;}
    }
    if(target==activeRow){
        if([field.text hasPrefix:@"[]"]){
            if(r.location>=2)r.location++;else if(NSMaxRange(r)>=2)r.length++;
        }
        [self loadRow:activeRow selection:r];
    }
    else {[self refresh];[self rebuildRows];}
    [[UISelectionFeedbackGenerator new] selectionChanged];
}
- (void)chooseToken:(LinkPencil *)chip forEvent:(UIEvent *)event {
    UITouch *touch=[event touchesForView:chip].anyObject;
    if(chip.task && touch && [touch locationInView:chip].x<chip.currentImage.size.width+4){[self toggleLinked:chip.linkedRow];return;}
    [self chooseToken:chip];
}
- (void)chooseToken:(LinkPencil *)chip {
    if (field.markedTextRange || NSMaxRange(chip.destination)>field.text.length) return;
    if(bookHandle && !snapshotMode && !chip.destination.location && (chip.tag==35||chip.tag==36)){[self toggleLinked:activeRow];return;}
    if (bookHandle && chip.linkedRow && chip.linkedRow!=rootKey) {
        [self openBranch:chip.linkedRow query:nil here:NO];return;
    }
    if (chip.tag>=31 && chip.tag<=33) {
        [self showPlugin:chip.destination];
        return;
    }
    [field becomeFirstResponder];
    field.selectedRange = chip.destination;
    if (chip.tag==35 || chip.tag==36) [field insertText:chip.tag==35 ? @"[x]" : @"[ ]"];
}
- (void)command:(UIButton *)b {
    if (field.markedTextRange) return;
    switch (b.tag) {
        case 14: [self selectFromCaret];return;
        case 13: {
            NSRange caret=field.selectedRange;
            if(!field.editable || caret.length || caret.location>field.text.length || local.unsaved)return;
            BOOL space=caret.location && ![NSCharacterSet.whitespaceAndNewlineCharacterSet characterIsMember:[field.text characterAtIndex:caret.location-1]];
            [field insertText:space?@" /":@"/"];
            return;
        }
        case 12: [field resignFirstResponder]; return;
        case 11: [self toggleRow:activeRow operation:3];return;
        case 10: [self change:4]; return;
        case 9: [self change:5]; return;
        case 8:
        case 7:
            if (bookHandle) { [self change:b.tag==8?10:9]; return; }
            if (b.tag==8) [field.undoManager redo]; else [field.undoManager undo];
            // A restored selection would swap Redo for Highlight under the finger.
            if (field.selectedRange.length) field.selectedRange = NSMakeRange(NSMaxRange(field.selectedRange),0);
            [self refresh];
            return;
    }
    NSRange r = field.selectedRange;
    BOOL slash=b.tag==26;
    if (b.tag != 6 && !slash) { [self apply:b.tag range:r url:@"" label:@""]; return; }
    NSRange original = r;
    uint32_t originalRow=activeRow, originalMirror=activeMirror;
    if(slash)r=suggestionRange;
    BOOL pencil = [b isKindOfClass:LinkPencil.class];
    if (pencil) r = ((LinkPencil *)b).destination;
    if (lastStyles.length==field.text.length*2 && NSMaxRange(r)<=field.text.length) {
        const uint16_t *styles = lastStyles.bytes;
        for (NSUInteger i=r.location;i<NSMaxRange(r);i++) if (blood_ios_interaction(styles[i])==2) return;
    }
    uint32_t bounds[4];
    NSData *src = [field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    BOOL editing = !slash && blood_ios_link(src.bytes,src.length/2,r.location,NSMaxRange(r),bounds,4,disabledPlugins);
    if (pencil && !editing) return;
    NSString *existing = nil;
    if (editing) {
        r = NSMakeRange(bounds[1],bounds[2]-bounds[1]);
        existing = [field.text substringWithRange:NSMakeRange(bounds[2]+2,bounds[3]-bounds[2]-3)];
    }
    UIControl *shade = [[UIControl alloc] initWithFrame:self.view.bounds];
    shade.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    shade.backgroundColor = [UIColor colorWithWhite:0 alpha:.28];
    shade.accessibilityViewIsModal = YES;
    [self.view addSubview:shade];
    UIStackView *sheet = [UIStackView new];
    sheet.axis = UILayoutConstraintAxisVertical;
    sheet.backgroundColor = Palette(0xffffff,0x2c2c2c);
    sheet.layer.cornerRadius = 28;
    sheet.spacing = 8;
    sheet.layoutMarginsRelativeArrangement = YES;
    sheet.layoutMargins = UIEdgeInsetsMake(22,26,18,26);
    sheet.translatesAutoresizingMaskIntoConstraints = NO;
    [shade addSubview:sheet];
    [NSLayoutConstraint activateConstraints:@[
        [sheet.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor constant:-8],
        [sheet.leadingAnchor constraintEqualToAnchor:shade.safeAreaLayoutGuide.leadingAnchor constant:8],
        [sheet.trailingAnchor constraintEqualToAnchor:shade.safeAreaLayoutGuide.trailingAnchor constant:-8]]];
    UITextField *input = [UITextField new], *title = [UITextField new];
    input.text = existing;
    input.placeholder = @"https://…";
    input.keyboardType = UIKeyboardTypeURL;
    input.autocapitalizationType = UITextAutocapitalizationTypeNone;
    input.autocorrectionType = UITextAutocorrectionTypeNo;
    input.returnKeyType = UIReturnKeyNext;
    title.text = slash?@"":[field.text substringWithRange:r];
    title.returnKeyType = UIReturnKeyDone;
    UIButton *done = [UIButton buttonWithType:UIButtonTypeCustom];
    done.layer.cornerRadius = 22;
    done.titleLabel.font = [UIFont systemFontOfSize:14 weight:UIFontWeightMedium];
    [done.widthAnchor constraintEqualToConstant:58].active = YES;
    [done setTitleColor:UIColor.systemBackgroundColor forState:UIControlStateNormal];
    [done setTitleColor:UIColor.systemBackgroundColor forState:UIControlStateDisabled];
    UIButton *cancel = [UIButton buttonWithType:UIButtonTypeSystem];
    cancel.titleLabel.font = done.titleLabel.font;
    cancel.tintColor = UIColor.labelColor;
    __weak UIButton *weakDone = done;
    __weak UITextField *weakURL = input, *weakTitle = title;
    UIAction *validate = [UIAction actionWithHandler:^(UIAction *action){
        NSURL *url = [NSURL URLWithString:weakURL.text];
        weakDone.enabled = url.host.length && [@[@"https",@"http"] containsObject:url.scheme] && [weakURL.text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location == NSNotFound;
        weakDone.backgroundColor = weakDone.enabled?UIColor.labelColor:UIColor.secondaryLabelColor;
    }];
    for (UITextField *item in @[input,title]) {
        UILabel *label = [UILabel new];
        label.text = item==input ? @"URL" : @"Title";
        label.font = [UIFont systemFontOfSize:14 weight:UIFontWeightMedium];
        item.accessibilityLabel = label.text;
        item.clearButtonMode = UITextFieldViewModeWhileEditing;
        item.backgroundColor = Palette(0xf3f3f3,0x363636);
        item.layer.cornerRadius = 11;
        item.layer.borderColor = UIColor.separatorColor.CGColor;
        item.layer.borderWidth = 1;
        item.leftView = [[UIView alloc] initWithFrame:CGRectMake(0,0,12,1)];
        item.leftViewMode = UITextFieldViewModeAlways;
        [item.heightAnchor constraintEqualToConstant:44].active = YES;
        [item addAction:validate forControlEvents:UIControlEventEditingChanged];
        [item addAction:[UIAction actionWithHandler:^(UIAction *a){
            UITextField *sender = a.sender;
            sender.layer.borderWidth = sender.isFirstResponder ? 3 : 1;
            sender.layer.borderColor = sender.isFirstResponder ? [UIColor colorWithWhite:.45 alpha:1].CGColor : UIColor.separatorColor.CGColor;
        }] forControlEvents:UIControlEventEditingDidBegin | UIControlEventEditingDidEnd];
        [sheet addArrangedSubview:label];
        [sheet addArrangedSubview:item];
        [sheet setCustomSpacing:15 afterView:item];
    }
    [input sendActionsForControlEvents:UIControlEventEditingChanged];
    [input addTarget:title action:@selector(becomeFirstResponder) forControlEvents:UIControlEventEditingDidEndOnExit];
    [cancel setTitle:@"Cancel" forState:UIControlStateNormal];
    [done setTitle:@"Done" forState:UIControlStateNormal];
    UIStackView *actions = [[UIStackView alloc] initWithArrangedSubviews:@[[UIView new],cancel,done]];
    actions.spacing = 18;
    [actions.heightAnchor constraintEqualToConstant:44].active = YES;
    [sheet addArrangedSubview:actions];
    __weak Editor *owner = self;
    __weak UIView *overlay = shade;
    UIAction *finish = [UIAction actionWithHandler:^(UIAction *a){
        Editor *editor = owner;
        BOOL save = a.sender==weakDone || a.sender==weakTitle;
        if (!editor || (save && !weakDone.enabled)) return;
        NSString *url = weakURL.text, *label = weakTitle.text;
        [overlay removeFromSuperview];
        if (editor->activeRow!=originalRow || editor->activeMirror!=originalMirror || !editor->field.editable || editor->field.markedTextRange ||
            ![src isEqualToData:[editor->field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding]]) return;
        [editor->field becomeFirstResponder];
        editor->field.selectedRange=original;
        if (save) [editor apply:6 range:r url:url label:label.length ? label : url];
    }];
    for (UIControl *control in @[cancel,shade,done]) [control addAction:finish forControlEvents:UIControlEventTouchUpInside];
    [title addAction:finish forControlEvents:UIControlEventEditingDidEndOnExit];
    [input becomeFirstResponder];
}
- (void)apply:(NSUInteger)action range:(NSRange)r url:(NSString *)url label:(NSString *)label {
    NSData *src = [field.text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSData *dest = [url dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSData *title = [label dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSMutableData *out = [NSMutableData dataWithLength:2*(src.length+title.length)+3*dest.length+8];
    uint32_t info[5];
    if (!blood_ios_format(src.bytes,src.length/2,r.location,NSMaxRange(r),action,dest.bytes,url.length,title.bytes,label.length,out.mutableBytes,out.length/2,info,5,disabledPlugins) ||
        (bookHandle && field.text.length-info[1]+info[2]>16384)) {
        if (action==6 || action==9) [self showReceipt:@"Can’t add this link. Nothing changed." key:nil];
        return;
    }
    NSString *replacement = [[NSString alloc] initWithCharacters:out.bytes length:info[2]];
    NSRange selection=NSMakeRange(info[3],info[4]);
    if(action==6 || action==9)selection=NSMakeRange(info[0]+info[2],0);
    if(action>=10 && action<=16){
        NSRange prior=field.selectedRange;
        NSUInteger start=blood_ios_highlight_position(prior.location,info,5);
        selection=NSMakeRange(start,blood_ios_highlight_position(NSMaxRange(prior),info,5)-start);
    }
    [field.undoManager beginUndoGrouping];
    field.selectedRange = NSMakeRange(info[0],info[1]);
    [field insertText:replacement];
    field.selectedRange = selection;
    [field.undoManager endUndoGrouping];
    [self refresh];
}
@end
