// Disposable simulator lab only. No arbitrary server URLs, account credentials,
// or file imports. Only copies opened by this session have a base to send.
#if TARGET_OS_SIMULATOR
static NSURLRequest *LabRequest(NSDictionary *payload){
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"http://127.0.0.1:4771/lab"]];
    request.HTTPMethod=@"POST";request.timeoutInterval=12;
    request.HTTPBody=[NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    [request setValue:@"1" forHTTPHeaderField:@"X-Blood-Lab"];
    [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    return request;
}
@interface LabWatch : NSObject <NSURLSessionTaskDelegate>
@property(nonatomic,copy) NSString *state;
@property(nonatomic,strong) NSURLSessionDataTask *task;
@property(nonatomic) BOOL touched;
@end
@implementation LabWatch
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {completionHandler(nil);}
- (void)read:(NSString *)base received:(void (^)(NSDictionary *))received {
    NSDictionary *payload=base?@{@"client":@"ios",@"action":@"check",@"base":base}:@{@"client":@"ios",@"action":@"open"};
    NSURLSession *session=[NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration delegate:self delegateQueue:NSOperationQueue.mainQueue];
    self.task=[session dataTaskWithRequest:LabRequest(payload) completionHandler:^(NSData *data,NSURLResponse *response,NSError *error){
        self.task=nil;
        id reply=!error && data.length && data.length<=(base?128:67108864) && [(NSHTTPURLResponse *)response statusCode]==200?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
        received([reply isKindOfClass:NSDictionary.class]?reply:nil);
    }];
    [self.task resume];[session finishTasksAndInvalidate];
}
- (void)check:(NSString *)base received:(void (^)(NSString *))received {
    if(self.task || !base || [self.state isEqual:@"expired"])return;
    [self read:base received:^(NSDictionary *reply){
        NSString *status=reply[@"state"];
        if(!status || ![@[@"changed",@"expired",@"unchanged"] containsObject:status])status=@"offline";
        if([status isEqual:@"offline"] && [self.state isEqual:@"changed"])return;
        if(![self.state isEqual:status])received(status);
    }];
}
- (void)latest:(NSString *)base received:(void (^)(NSDictionary *))received {
    [self read:nil received:^(NSDictionary *reply){
        NSString *next=reply[@"base"];
        if(self.touched || ![reply[@"state"] isEqual:@"ready"] || ![reply[@"nodes"] isKindOfClass:NSArray.class] ||
           ![next isKindOfClass:NSString.class] || ![[NSUUID alloc] initWithUUIDString:next] || [next isEqual:base]){received(nil);return;}
        // An open reply can already be stale, or belong to a restarted lab.
        [self read:base received:^(NSDictionary *old){
            if(self.touched || ![old[@"state"] isEqual:@"changed"]){received(nil);return;}
            [self read:next received:^(NSDictionary *fresh){received([fresh[@"state"] isEqual:@"unchanged"]?reply:nil);}];
        }];
    }];
}
@end
static NSArray *LabNodes(uint64_t book){
    uint8_t dummy=0;
    uint32_t n=blood_ios_to_json(book,&dummy,0);
    if(!n)return nil;
    NSMutableData *data=[NSMutableData dataWithLength:n];
    if(blood_ios_to_json(book,data.mutableBytes,n)!=n)return nil;
    id rows=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [rows isKindOfClass:NSArray.class]?rows:nil;
}

static NSDictionary *LabRow(NSArray *nodes,id identifier){
    if(![identifier isKindOfClass:NSString.class])return nil;
    for(NSDictionary *row in nodes)if([row[@"id"] compare:identifier options:NSLiteralSearch]==NSOrderedSame)return row;
    return nil;
}
static BOOL LabCanQueue(LocalBook *store){
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    NSDictionary *lab=store.lab;
    for(NSDictionary *step in lab[@"steps"])if(!step[@"beforeId"] && ![@[@"text",@"complete",@"insert",@"split",@"mirror"] containsObject:step[@"kind"]])return NO;
    return [prefs boolForKey:@"SyncLab"] && [lab[@"base"] isEqual:[prefs stringForKey:[store.name stringByAppendingString:@".labBase"]]] &&
        !lab[@"attempt"] && !lab[@"invalid"] && [lab[@"steps"] count]<128 &&
        !store.locked && !store.unsaved && ![prefs boolForKey:[store.name stringByAppendingString:@".expired"]];
}
// Keys belong to one open book. Resolve the original parent again in the
// destination copy and never substitute a mirror, a reused key or Home.
static NSDictionary *LabDraft(LocalBook *store,uint64_t book,NSDictionary *change){
    NSString *parent=change[@"parentID"];
    if(![parent isKindOfClass:NSString.class] || !book || !LabCanQueue(store) || [store.lab[@"steps"] count] ||
       [NSUserDefaults.standardUserDefaults objectForKey:[store.name stringByAppendingString:@".draft"]])return nil;
    NSArray *nodes=LabNodes(book);
    NSDictionary *original=LabRow(nodes,change[@"originalID"]);
    if(![original[@"parentId"] isEqual:parent] || original[@"mirrorOf"]!=NSNull.null)return nil;
    for(NSDictionary *row in nodes)if([row[@"parentId"] isEqual:parent] &&
        [row[@"text"] compare:change[@"text"][0] options:NSLiteralSearch]==NSOrderedSame)return nil;
    NSData *identity=[parent dataUsingEncoding:NSUTF8StringEncoding];
    uint32_t key=blood_ios_physical_key(book,identity.bytes,identity.length);
    if(!key || !blood_ios_can_insert(book,key,3))return nil;
    return @{@"parent":@(key),@"identity":parent,@"text":change[@"text"][0],@"recovered":@YES};
}
// Only the source, its anchor and the following sibling can change links.
static BOOL LabSwapMatches(NSArray *before,NSArray *after,NSDictionary *step){
    BOOL indent=step[@"beforeId"]==NSNull.null;
    NSDictionary *source=LabRow(before,step[@"id"]),*anchor=LabRow(before,indent?step[@"to"]:step[@"beforeId"]);
    if(!source || !anchor || before.count!=after.count || LabRow(before,source[@"prevSiblingId"])!=anchor ||
       ![anchor[@"parentId"] isEqual:source[@"parentId"]] || (!indent && ![source[@"parentId"] isEqual:step[@"to"]]))return NO;
    for(NSUInteger i=0;i<before.count;i++){
        NSDictionary *row=before[i];
        if(indent && [row[@"parentId"] isEqual:anchor[@"id"]])return NO;
        NSMutableDictionary *expected=row.mutableCopy;
        if(row==source){
            expected[@"prevSiblingId"]=indent?NSNull.null:anchor[@"prevSiblingId"];
            if(indent)expected[@"parentId"]=anchor[@"id"];
        }else if(row==anchor && !indent)expected[@"prevSiblingId"]=source[@"id"];
        else if([row[@"prevSiblingId"] isEqual:source[@"id"]])expected[@"prevSiblingId"]=anchor[@"id"];
        if(![expected isEqual:after[i]])return NO;
    }
    return YES;
}
// Return relinks the next sibling or the first child. Compare the whole
// physical projection so a partial edit never authorizes Undo or Redo.
static NSArray *LabSplitProjection(NSArray *base,NSDictionary *step){
    if(![base isKindOfClass:NSArray.class] || ![step[@"kind"] isEqual:@"split"])return nil;
    NSString *newId=step[@"id"],*sourceId=step[@"sourceId"],*left=step[@"leftText"],*right=step[@"text"];
    NSNumber *stamp=step[@"createdAt"];
    if(![newId isKindOfClass:NSString.class] || !newId.length || ![sourceId isKindOfClass:NSString.class] || !sourceId.length ||
       ![left isKindOfClass:NSString.class] || ![right isKindOfClass:NSString.class] || ![stamp isKindOfClass:NSNumber.class] ||
       [newId isEqual:sourceId] || left.length>16384 || right.length>16384 ||
       [stamp longLongValue]<=0 || [stamp doubleValue]>9007199254740991.0 ||
       [stamp doubleValue]!=(double)[stamp longLongValue])return nil;
    NSDictionary *source=LabRow(base,sourceId);
    BOOL child=[step[@"firstChild"] boolValue];
    if(!source || LabRow(base,newId) || source[@"mirrorOf"]!=NSNull.null || (!child && [source[@"isTask"] boolValue]) ||
       (source[@"kind"]!=NSNull.null && !(child && [source[@"kind"] isEqual:@"paragraph"])) ||
       [source[@"completed"] boolValue] || [source[@"locked"] boolValue] ||
       ![source[@"text"] isEqual:[left stringByAppendingString:right]])return nil;
    if(child && (right.length || [source[@"collapsed"] boolValue]))return nil;
    id parentId=child?sourceId:source[@"parentId"]?:NSNull.null;
    id previous=child?NSNull.null:sourceId;
    id key=parentId;
    for(NSUInteger depth=0;key!=NSNull.null;depth++){
        if(depth>=base.count)return nil;
        NSDictionary *parent=LabRow(base,key);
        if(!parent || parent[@"mirrorOf"]!=NSNull.null || [parent[@"locked"] boolValue])return nil;
        key=parent[@"parentId"]?:NSNull.null;
    }
    NSMutableArray *expected=[NSMutableArray arrayWithCapacity:base.count+1];
    NSDictionary *follower=nil;
    for(NSDictionary *row in base){
        NSMutableDictionary *next=row.mutableCopy;
        if(row==source){
            next[@"text"]=left;
        }else if([row[@"parentId"] isEqual:parentId] && [row[@"prevSiblingId"] isEqual:previous]){
            if(follower || row[@"mirrorOf"]!=NSNull.null || [row[@"locked"] boolValue])return nil;
            follower=row;
            next[@"prevSiblingId"]=newId;
        }
        [expected addObject:next];
    }
    if(child && !follower)return nil;
    [expected addObject:@{
        @"id":newId,@"parentId":parentId,@"prevSiblingId":previous,@"text":right,
        @"isTask":@(source[@"kind"]==NSNull.null && [source[@"isTask"] boolValue]),@"completed":@NO,@"collapsed":@NO,@"bookmarkedAt":NSNull.null,
        @"locked":@NO,@"mirrorOf":NSNull.null,@"createdAt":stamp,@"updatedAt":stamp,
        @"origin":NSNull.null,@"kind":source[@"kind"]
    }];
    return expected;
}
// The picker appends; Outdent splices after the parent. Undo/Redo can
// retract or replay that exact intent. Never coalesce typing across it.
static void LabRecord(LocalBook *store,uint64_t book,uint32_t history,NSDictionary *picked){
    NSDictionary *saved=store.lab;
    if(!saved || saved[@"attempt"] || saved[@"invalid"])return;
    NSArray *nodes=LabNodes(book),*previous=saved[@"origin"];
    NSMutableDictionary *journal=saved.mutableCopy;
    NSMutableArray *steps=[saved[@"steps"] mutableCopy];
    NSMutableArray *redo=[saved[@"redoInserts"] mutableCopy]?:[NSMutableArray array];
    NSMutableArray *swaps=[saved[@"redoSwaps"] mutableCopy]?:[NSMutableArray array];
    if(!history){[redo removeAllObjects];[swaps removeAllObjects];}
    NSDictionary *move=picked?:saved[@"move"];
    if(history==10 && nodes.count>previous.count && redo.count)move=redo.lastObject;
    if(!nodes || !previous || !steps)journal[@"invalid"]=@YES;
    BOOL mirror=[move[@"kind"] isEqual:@"mirror"];
    BOOL insertion=mirror || [move[@"kind"] isEqual:@"insert"];
    BOOL split=[move[@"kind"] isEqual:@"split"];
    BOOL creation=insertion || split;
    NSString *splitSource=nil;
    if(picked){
        journal[@"move"]=picked;
        [journal removeObjectForKey:@"beforeInsert"];
        if(!creation)[steps addObject:picked];
    }
    // Blood appends the wire record even when the visible bullet is in the
    // middle of the outline. A reused row key alone never authorizes Redo.
    if(creation && (picked || nodes.count!=previous.count)){
        if(split){
            NSArray *projected=nil;
            if(!picked && history==9){
                // Undo retracts the latest split record, restoring the left
                // half and the follower link as one exact projection.
                if(![steps.lastObject isEqual:move] || nodes.count+1!=previous.count ||
                   !(projected=LabSplitProjection(nodes,move)) || ![previous isEqual:projected])journal[@"invalid"]=@YES;
                else {
                    [steps removeLastObject];[redo addObject:move];
                    [journal removeObjectsForKeys:@[@"move",@"beforeInsert",@"undone"]];
                    splitSource=move[@"sourceId"];
                }
            }else if((!picked && (history!=10 || ![redo.lastObject isEqual:move])) ||
               !(projected=LabSplitProjection(previous,move)) || ![nodes isEqual:projected])journal[@"invalid"]=@YES;
            else {
                if(!picked)[redo removeLastObject];
                journal[@"move"]=move;[steps addObject:move];[journal removeObjectForKey:@"undone"];
                splitSource=move[@"sourceId"];
            }
        }else if(!picked && history==9){
            // The removed record must be the latest live insertion. Comparing
            // its intact prefix avoids storing another full book per capture.
            if(![steps.lastObject isEqual:move] || nodes.count+1!=previous.count ||
               ![previous.lastObject[@"id"] isEqual:move[@"id"]] ||
               ![nodes isEqual:[previous subarrayWithRange:NSMakeRange(0,nodes.count)]])journal[@"invalid"]=@YES;
            else {
                [steps removeLastObject];[redo addObject:move];
                [journal removeObjectsForKeys:@[@"move",@"beforeInsert",@"undone"]];
            }
        }else{
            NSDictionary *child=nodes.lastObject;
            NSDictionary *source=mirror?LabRow(previous,move[@"sourceId"]):nil;
            NSString *expected=mirror?source[@"text"]:move[@"text"];
            if((!picked && (history!=10 || ![redo.lastObject isEqual:move])) ||
               nodes.count!=previous.count+1 || ![[nodes subarrayWithRange:NSMakeRange(0,previous.count)] isEqual:previous] ||
               LabRow(previous,move[@"id"]) || (!(mirror && move[@"parentId"]==NSNull.null) && !LabRow(previous,move[@"parentId"])) ||
               ![child[@"id"] isEqual:move[@"id"]] || ![child[@"parentId"] isEqual:move[@"parentId"]] ||
               !expected || (mirror && source[@"mirrorOf"]!=NSNull.null) ||
               ![child[@"mirrorOf"] isEqual:mirror?move[@"sourceId"]:NSNull.null] ||
               [child[@"text"] compare:expected options:NSLiteralSearch]!=NSOrderedSame ||
               ![child[@"createdAt"] isEqual:move[@"createdAt"]])journal[@"invalid"]=@YES;
            else {
                if(!picked)[redo removeLastObject];
                journal[@"move"]=move;[steps addObject:move];[journal removeObjectForKey:@"undone"];
            }
        }
    }else if(nodes.count!=previous.count)journal[@"invalid"]=@YES;
    else if(picked[@"beforeId"]){
        if(!LabSwapMatches(previous,nodes,picked))journal[@"invalid"]=@YES;
    }else if(!picked && (move[@"beforeId"] || swaps.count)){
        // Text Undo can alternate with structural Undo. A change of links,
        // not the direction of the last move, identifies the structural step.
        for(NSUInteger i=0;i<nodes.count;i++)if(![nodes[i][@"prevSiblingId"] isEqual:previous[i][@"prevSiblingId"]]){
            if(history==9 && move[@"beforeId"] && [steps.lastObject isEqual:move] && LabSwapMatches(nodes,previous,move)){
                [swaps addObject:move];[steps removeLastObject];[journal removeObjectForKey:@"move"];
            }else if(history==10 && swaps.count && LabSwapMatches(previous,nodes,swaps.lastObject)){
                journal[@"move"]=swaps.lastObject;[steps addObject:swaps.lastObject];[swaps removeLastObject];
            }else journal[@"invalid"]=@YES;
            break;
        }
    }else if(!picked && move && !creation){
        id parent=LabRow(nodes,move[@"id"])[@"parentId"];
        BOOL applied=[parent isEqual:move[@"to"]];
        if(!applied && !saved[@"undone"]){
            if(history!=9 || ![steps.lastObject isEqual:move])journal[@"invalid"]=@YES;
            else {[steps removeLastObject];journal[@"undone"]=@YES;}
        }else if(applied && saved[@"undone"]){
            if(history!=10)journal[@"invalid"]=@YES;
            else {[steps addObject:move];[journal removeObjectForKey:@"undone"];}
        }
    }
    for(NSUInteger i=0;i<MIN(nodes.count,previous.count) && !journal[@"invalid"];i++){
        NSDictionary *before=previous[i],*after=nodes[i];
        if([before[@"id"] compare:after[@"id"] options:NSLiteralSearch]!=NSOrderedSame){journal[@"invalid"]=@YES;break;}
        if(splitSource && [after[@"id"] compare:splitSource options:NSLiteralSearch]==NSOrderedSame)continue;
        if(![before[@"completed"] isEqual:after[@"completed"]]){
            // Undo removes the unsent command, so Undo of a preceding
            // Quick add can still verify and remove its exact final slot.
            NSDictionary *last=steps.lastObject;
            if(history==9){
                if(![last[@"kind"] isEqual:@"complete"] || [last[@"id"] compare:after[@"id"] options:NSLiteralSearch]!=NSOrderedSame || ![last[@"completed"] isEqual:before[@"completed"]])journal[@"invalid"]=@YES;
                else [steps removeLastObject];
            }else [steps addObject:@{@"kind":@"complete",@"id":after[@"id"],@"completed":after[@"completed"],@"before":before[@"text"]}];
        }
        NSString *start=before[@"text"],*end=after[@"text"];
        if([start compare:end options:NSLiteralSearch]==NSOrderedSame)continue;
        NSDictionary *last=steps.lastObject;
        if([last[@"kind"] isEqual:@"text"] && [last[@"id"] compare:after[@"id"] options:NSLiteralSearch]==NSOrderedSame){
            start=last[@"before"];[steps removeLastObject];
        }
        if([start compare:end options:NSLiteralSearch]!=NSOrderedSame)[steps addObject:@{@"kind":@"text",@"id":after[@"id"],@"text":end,@"before":start}];
    }
    if(!history && saved[@"undone"])[journal removeObjectForKey:@"undone"];
    if(!history && saved[@"undone"] && !picked)[journal removeObjectsForKeys:@[@"move",@"beforeInsert"]];
    // Undo can uncover a swap beneath a capture or a capture beneath a swap.
    // Keep the latest physical operation regardless of its kind.
    if(!journal[@"move"])for(NSDictionary *step in steps.reverseObjectEnumerator){
        if(step[@"beforeId"] || step[@"sourceId"] || [step[@"kind"] isEqual:@"insert"]){journal[@"move"]=step;break;}
    }
    if(redo.count)journal[@"redoInserts"]=redo;else [journal removeObjectForKey:@"redoInserts"];
    if(swaps.count)journal[@"redoSwaps"]=swaps;else [journal removeObjectForKey:@"redoSwaps"];
    if(steps.count>128)journal[@"invalid"]=@YES;
    journal[@"steps"]=steps?:@[];journal[@"origin"]=nodes?:previous;store.lab=journal;
}

// Keep literal Markdown for review, but never expose a spoiler by truncating
// the closing delimiter before Blood has masked the entire source.
static NSString *LabPreview(NSString *text){
    if(!text.length || ![text containsString:@"||"])return text;
    NSData *source=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSMutableData *out=[NSMutableData dataWithLength:source.length*2];
    uint32_t n=blood_ios_review_text(source.bytes,text.length,out.mutableBytes,out.length/2);
    return n?[[NSString alloc] initWithCharacters:out.bytes length:n]:@"[spoiler]";
}
static NSString *LabChoiceResult(NSDictionary *choice,NSArray *nodes){
    if(![choice[@"note"] isKindOfClass:NSString.class])return nil;
    NSDictionary *row=LabRow(nodes,choice[@"note"]);
    if(choice[@"expected"]==NSNull.null)return row?@"The bullet is back in the shared copy.":@"The bullet is absent from the shared copy.";
    if(![choice[@"expected"] isKindOfClass:NSString.class])return nil;
    if(!row)return @"This bullet is missing from the shared copy.";
    if([row[@"text"] compare:choice[@"expected"] options:NSLiteralSearch]!=NSOrderedSame)return @"The shared copy differs from the text you chose.";
    return [choice[@"mine"] boolValue]?@"The shared copy matches your earlier edit.":@"The shared copy matches the text you kept.";
}
static void LabReveal(UITableViewCell *cell, UIListContentConfiguration *line, BOOL primary,NSString *version){
    NSString *text=primary?line.text:line.secondaryText;
    NSString *masked=LabPreview(text);
    if(masked==text || [text isEqual:masked])return;
    if(primary)line.text=masked;else line.secondaryText=masked;
    __weak UITableViewCell *row=cell;
    UIButton *eye=[UIButton buttonWithType:UIButtonTypeSystem];
    eye.frame=CGRectMake(0,0,44,44);
    eye.accessibilityLabel=[@"Show spoilers in " stringByAppendingString:version];
    [eye setImage:[UIImage systemImageNamed:@"eye"] forState:UIControlStateNormal];
    [eye addAction:[UIAction actionWithHandler:^(UIAction *a){
        UIButton *sender=a.sender;
        BOOL show=[(primary?line.text:line.secondaryText) isEqual:masked];
        [sender setImage:[UIImage systemImageNamed:show?@"eye.slash":@"eye"] forState:UIControlStateNormal];
        sender.accessibilityLabel=[(show?@"Hide spoilers in ":@"Show spoilers in ") stringByAppendingString:version];
        NSString *next=show?text:masked;
        if(primary)line.text=next;else line.secondaryText=next;
        row.contentConfiguration=line;
        [row invalidateIntrinsicContentSize];
    }] forControlEvents:UIControlEventTouchUpInside];
    if(cell.accessoryView){
        UIStackView *tools=[[UIStackView alloc] initWithArrangedSubviews:@[eye,cell.accessoryView]];
        tools.distribution=UIStackViewDistributionFillEqually;
        tools.frame=CGRectMake(0,0,88,44);
        cell.accessoryView=tools;
    }else cell.accessoryView=eye;
}
static void LabCopy(UIViewController *page, NSString *value, void (^copy)(void)){
    if([LabPreview(value) isEqual:value]){copy();return;}
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Copy full text?" message:@"The clipboard will include hidden spoilers and Markdown." preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:@"Copy full text" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){copy();}]];
    [page presentViewController:ask animated:YES completion:nil];
}
// Never send display captions to the Worker or use them for copying text.
static NSString *LabCaption(uint64_t book,NSString *text){
    if(!text.length)return @"Empty bullet";
    text=LabPreview(text);
    NSData *source=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint16_t label[16384];
    uint32_t count=blood_ios_caption(book,source.bytes,text.length,label,16384);
    return count?[[NSString alloc] initWithCharacters:label length:count]:@"Long note";
}
static NSArray *LabComparisonRows(uint64_t book){
    NSArray *nodes=LabNodes(book);
    if(!nodes)return nil;
    NSMutableArray *result=[NSMutableArray array];
    for(NSDictionary *row in nodes){
        NSMutableDictionary *shown=row.mutableCopy;
        NSString *text=row[@"text"];
        if(text.length)shown[@"caption"]=LabCaption(book,text);
        [result addObject:shown];
    }
    return result;
}
static NSDictionary *LabFollower(NSArray *nodes,NSDictionary *row){
    for(NSDictionary *next in nodes)if([next[@"prevSiblingId"] isKindOfClass:NSString.class] &&
        [next[@"prevSiblingId"] compare:row[@"id"] options:NSLiteralSearch]==NSOrderedSame)return next;
    return nil;
}
static NSString *LabOrder(NSArray *nodes,NSDictionary *row,NSString *pair,BOOL *includesPredecessor){
    NSDictionary *other=LabRow(nodes,pair);
    if(!other || ![other[@"parentId"] isEqual:row[@"parentId"]])return nil;
    for(NSDictionary *first in @[row,other]){
        NSDictionary *next=first;
        NSMutableArray *order=[NSMutableArray array];
        while(next && order.count<5){
            NSString *name=next[@"mirrorOf"]==NSNull.null?QuickAddPreview(LabPreview(next[@"caption"]?:next[@"text"]),54):@"Mirror";
            [order addObject:[NSString stringWithFormat:@"%lu. %@",(unsigned long)order.count+1,name.length?name:@"Empty bullet"]];
            if(next==(first==row?other:row)){
                *includesPredecessor=first==row || first[@"prevSiblingId"]==NSNull.null;
                return [order componentsJoinedByString:@"\n"];
            }
            next=LabFollower(nodes,next);
        }
    }
    return nil;
}
static NSArray *LabComparisonCommands(NSDictionary *lab){
    NSArray *commands=lab[@"frozen"][@"commands"];
    if(commands.count==1 && [commands.firstObject[@"kind"] isEqual:@"removeMirror"])return commands;
    NSUInteger count=[lab[@"undoneSwaps"] unsignedIntegerValue];
    NSMutableArray *result=[NSMutableArray array];
    for(NSDictionary *step in [commands reverseObjectEnumerator]){
        if(result.count>=count)break;
        if([step[@"kind"] isEqual:@"move"] && step[@"before"])[result addObject:step];
    }
    return result;
}
static NSString *LabLocation(NSArray *nodes,NSDictionary *row,BOOL position,BOOL follower){
    NSDictionary *container=LabRow(nodes,row[@"parentId"]);
    NSString *parent=LabPreview(container[@"caption"]?:container[@"text"]?:@"Home");
    if(!position)return parent;
    NSDictionary *next=follower?LabFollower(nodes,row):nil;
    if(next)return [NSString stringWithFormat:@"%@ · Before %@",QuickAddPreview(parent,21),next[@"mirrorOf"]==NSNull.null?QuickAddPreview(LabPreview(next[@"caption"]?:next[@"text"]),38):@"a mirror"];
    NSDictionary *before=LabRow(nodes,row[@"prevSiblingId"]);
    if(!before)return [parent stringByAppendingString:@" · First"];
    NSString *name=before[@"mirrorOf"]==NSNull.null?(before[@"caption"]?:before[@"text"]):@"a mirror";
    return [NSString stringWithFormat:@"%@ · After %@",QuickAddPreview(parent,21),QuickAddPreview(LabPreview(name),38)];
}
static NSString *LabMirrorLocation(NSArray *nodes,NSDictionary *row){
    NSDictionary *source=LabRow(nodes,row[@"mirrorOf"]);
    NSString *name=QuickAddPreview(LabPreview(source[@"caption"]?:source[@"text"]?:@""),54);
    return [NSString stringWithFormat:@"Mirror of “%@”\n%@",name.length?name:@"Empty bullet",LabLocation(nodes,row,YES,NO)];
}
// Match opaque IDs by byte,
// not display order, canonical Unicode equivalence or a mirror's fallback.
static NSArray *LabDifferences(NSArray *earlier,NSArray *current,NSArray *sent,NSArray *commands){
    if(!earlier||!current)return nil;
    NSMutableDictionary *byID=[NSMutableDictionary dictionary];
    for(NSDictionary *row in current){
        NSData *key=[row[@"id"] dataUsingEncoding:NSUTF8StringEncoding];
        byID[key]=row;
    }
    NSMutableArray *changes=[NSMutableArray array];
    NSDictionary *removedMirror=nil;
    NSMutableSet *shownLinks=[NSMutableSet set];
    for(NSDictionary *row in earlier){
        NSData *key=[row[@"id"] dataUsingEncoding:NSUTF8StringEncoding];
        NSDictionary *other=byID[key];
        // A late Undo can remove only the occurrence. Never offer to copy
        // or recreate the mirror's stale fallback as a separate text note.
        if(row[@"mirrorOf"]!=NSNull.null){
            if(!other && !sent)[changes addObject:@{@"mirror":@YES,@"intent":@"Local mirror",@"text":@[LabMirrorLocation(earlier,row),NSNull.null]}];
            NSDictionary *step=commands.firstObject;
            if(!other && sent && [step[@"kind"] isEqual:@"removeMirror"] &&
               [[step[@"id"] dataUsingEncoding:NSUTF8StringEncoding] isEqual:key] &&
               [row[@"mirrorOf"] compare:step[@"sourceId"] options:NSLiteralSearch]==NSOrderedSame && !LabRow(sent,row[@"id"]))
                removedMirror=@{@"mirror":@YES,@"removed":@YES,@"text":@[LabMirrorLocation(earlier,row),NSNull.null]};
            [byID removeObjectForKey:key];continue;
        }
        NSString *old=row[@"text"],*now=other[@"text"];
        // Peers can change a different bullet while the reply is missing.
        // The old wording of that bullet isn't an unsent local draft.
        NSDictionary *original=LabRow(sent,row[@"id"]);
        BOOL text=!now || [old compare:now options:NSLiteralSearch]!=NSOrderedSame;
        BOOL moved=now ? ![other[@"parentId"] isEqual:row[@"parentId"]] : original!=nil;
        // A peer can take the slot after a parent without reparenting our
        // outdented bullet. A changed neighbor isn't an unsent local move.
        NSString *swap=nil,*selected=nil;
        for(NSDictionary *cmd in commands)if([cmd[@"kind"] isEqual:@"move"] && (cmd[@"before"] || cmd[@"beforeId"]) &&
            [[cmd[@"id"] dataUsingEncoding:NSUTF8StringEncoding] isEqual:key]){
                swap=cmd[@"beforeId"]?:cmd[@"before"];
                if((id)swap==NSNull.null)swap=nil;
                selected=cmd[@"selectedID"];
            }
        BOOL changedLink=![other[@"prevSiblingId"] isEqual:row[@"prevSiblingId"]];
        BOOL changedFollower=swap && now && ![(LabFollower(earlier,row)[@"id"]?:NSNull.null) isEqual:(LabFollower(current,other)[@"id"]?:NSNull.null)];
        // Return already explains its follower's relink.
        BOOL splitLink=NO;
        if(!sent)for(NSDictionary *command in commands)if([command[@"kind"] isEqual:@"split"]){
            id previous=command[@"firstChild"]?NSNull.null:command[@"sourceId"];
            if(([row[@"prevSiblingId"] isEqual:command[@"id"]] && [other[@"prevSiblingId"] isEqual:previous]) ||
               ([row[@"prevSiblingId"] isEqual:previous] && [other[@"prevSiblingId"] isEqual:command[@"id"]]))splitLink=YES;
        }
        BOOL shifted=now && !moved && !splitLink && (sent?(swap && changedLink && ![original[@"prevSiblingId"] isEqual:row[@"prevSiblingId"]]):(changedLink || changedFollower));
        BOOL draft=text && (!original || [old compare:original[@"text"] options:NSLiteralSearch]!=NSOrderedSame);
        BOOL move=shifted || (moved && (!original || ![original[@"parentId"] isEqual:row[@"parentId"]]));
        BOOL completion=other && ![row[@"completed"] isEqual:other[@"completed"]] && (!original || ![row[@"completed"] isEqual:original[@"completed"]]);
        if(draft || move || completion){
            NSMutableDictionary *change=[@{@"text":@[old,now?:NSNull.null],@"draft":@(draft),@"move":@(move)} mutableCopy];
            if(!sent && draft)change[@"draftID"]=row[@"id"];
            if(shifted && !draft && !completion && !swap)change[@"linkOnly"]=key;
            if(completion){
                change[@"completion"]=@[row[@"completed"],other[@"completed"]];
                if(!sent)change[@"completionID"]=row[@"id"];
                if(sent)change[@"showID"]=other[@"id"];
            }
            if(sent && draft && [old stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length){
                change[@"parentID"]=row[@"parentId"];
                change[@"originalID"]=row[@"id"];
                change[@"location"]=LabLocation(earlier,row,NO,NO);
                // Only offer the original when it still holds exactly the
                // submitted wording. Hidden text needs an explicit review.
                if(now && original && !move && !completion && ![other[@"locked"] boolValue] &&
                   other[@"mirrorOf"]==NSNull.null && [now compare:original[@"text"] options:NSLiteralSearch]==NSOrderedSame &&
                   [LabPreview(old) isEqual:old] && [LabPreview(now) isEqual:now] &&
                   ![now containsString:@"](files/"] && ![now containsString:@"](images/"] &&
                   ![old containsString:@"](files/"] && ![old containsString:@"](images/"])change[@"unchanged"]=@YES;
                for(NSDictionary *peer in current)if([peer[@"parentId"] isEqual:row[@"parentId"]] &&
                    [peer[@"text"] compare:old options:NSLiteralSearch]==NSOrderedSame)change[@"alreadyAdded"]=@YES;
            }
            if(!sent && other)change[@"currentLocation"]=LabLocation(current,other,NO,NO);
            if(moved || shifted){
                change[@"places"]=@[LabLocation(earlier,row,shifted,changedFollower),now?LabLocation(current,other,shifted,changedFollower):@""];
                if(shifted && swap){
                    NSDictionary *target=LabRow(current,selected)?:other;
                    change[@"showID"]=target[@"id"];
                    change[@"showTitle"]=QuickAddPreview(LabPreview(target[@"caption"]?:target[@"text"]),42);
                    BOOL left=NO,right=NO;
                    NSString *a=LabOrder(earlier,row,swap,&left),*b=LabOrder(current,other,swap,&right);
                    if(!text && a && b && ![a isEqual:b]){
                        change[@"order"]=@[a,b];
                        // Hide the companion's redundant link change only if
                        // both lists already show what precedes that bullet.
                        if(left && right)[shownLinks addObject:[swap dataUsingEncoding:NSUTF8StringEncoding]];
                        change[@"places"]=@[LabLocation(earlier,row,NO,NO),LabLocation(current,other,NO,NO)];
                    }
                }
                NSDictionary *destination=LabRow(current,row[@"parentId"]);
                BOOL append=![other[@"locked"] boolValue];
                for(NSDictionary *n in earlier)if([n[@"prevSiblingId"] isEqual:row[@"id"]])append=NO;
                for(NSDictionary *n in current)if([n[@"prevSiblingId"] isEqual:row[@"id"]] && (n[@"mirrorOf"]!=NSNull.null || [n[@"locked"] boolValue]))append=NO;
                if(!append)change[@"unsupported"]=@YES;
                else if(row[@"parentId"]==NSNull.null)change[@"target"]=@"Home";
                else if(destination && ![destination[@"locked"] boolValue])change[@"target"]=LabPreview(destination[@"text"]);
            }
            if(!text && row[@"caption"])change[@"caption"]=row[@"caption"];
            if(shifted)change[@"shifted"]=@YES;
            if(!sent)for(NSDictionary *command in commands){
                BOOL split=[command[@"kind"] isEqual:@"split"];
                BOOL identity=[[command[@"id"] dataUsingEncoding:NSUTF8StringEncoding] isEqual:key];
                BOOL source=split && !command[@"firstChild"] && [[command[@"sourceId"] dataUsingEncoding:NSUTF8StringEncoding] isEqual:key];
                id previous=command[@"firstChild"]?NSNull.null:command[@"sourceId"];
                BOOL follower=split && (([row[@"prevSiblingId"] isEqual:command[@"id"]] && [other[@"prevSiblingId"] isEqual:previous]) ||
                    ([row[@"prevSiblingId"] isEqual:previous] && [other[@"prevSiblingId"] isEqual:command[@"id"]]));
                if(!identity && !source && !follower)continue;
                if(split)change[@"intent"]=command[@"firstChild"]?@"Your first child":@"Your split";
                else if([command[@"kind"] isEqual:@"outdent"])change[@"intent"]=@"Your outdent";
                else if([command[@"kind"] isEqual:@"insert"])change[@"intent"]=@"Your Quick add";
                else if([command[@"kind"] isEqual:@"move"])change[@"intent"]=swap?@"Bullet order":@"Your move";
                else if(!change[@"intent"])change[@"intent"]=@"Your edit";
            }
            if(change[@"intent"]) [changes insertObject:change atIndex:0];
            else [changes addObject:change];
        }
        [byID removeObjectForKey:key];
    }
    for(NSDictionary *change in [changes copy])if(change[@"linkOnly"] && !change[@"intent"] && [shownLinks containsObject:change[@"linkOnly"]])
        [changes removeObjectIdenticalTo:change];
    for(NSDictionary *row in current)if(byID[[row[@"id"] dataUsingEncoding:NSUTF8StringEncoding]]){
        if(row[@"mirrorOf"]!=NSNull.null){
            if(!sent || LabRow(sent,row[@"id"])){
                NSMutableDictionary *change=[@{@"mirror":@YES,@"intent":@"Shared mirror",@"text":@[NSNull.null,LabMirrorLocation(current,row)]} mutableCopy];
                if(sent){change[@"undo"]=@YES;change[@"showID"]=row[@"id"];change[@"sourceId"]=row[@"mirrorOf"];}
                [changes addObject:change];
            }
            continue;
        }
        if(!sent)[changes addObject:@{@"text":@[NSNull.null,row[@"text"]],@"intent":@"Only in the shared copy"}];
        else if(LabRow(sent,row[@"id"]))[changes addObject:@{@"text":@[NSNull.null,row[@"text"]],@"undo":@YES}];
    }
    if(removedMirror)[changes addObject:removedMirror];
    return changes;
}

@interface LabDifferencesPage : UITableViewController
@property(nonatomic,copy) NSArray *changes;
@property(nonatomic) BOOL preview;
@property(nonatomic,copy) NSString *previewNote;
@property(nonatomic) BOOL oldSnapshot;
@property(nonatomic,copy) NSString *syncStatus;
@property(nonatomic,copy) NSString *choiceResult;
@property(nonatomic) BOOL unsent;
@property(nonatomic) BOOL viewingLocal;
@property(nonatomic,copy) NSIndexPath *copied;
@property(nonatomic,copy) void (^visit)(void);
@property(nonatomic,copy) void (^reviewed)(void);
@property(nonatomic,copy) void (^rescue)(NSDictionary *);
@property(nonatomic,copy) void (^showShared)(NSString *,NSString *,NSArray *);
@end
@implementation LabDifferencesPage
- (void)viewDidLoad {
    [super viewDidLoad];self.title=@"Compare copies";
    UINavigationBarAppearance *header=[UINavigationBarAppearance new];[header configureWithOpaqueBackground];
    header.backgroundColor=UIColor.systemGroupedBackgroundColor;
    self.navigationItem.standardAppearance=header;self.navigationItem.scrollEdgeAppearance=header;
    [NSNotificationCenter.defaultCenter addObserver:self.tableView selector:@selector(reloadData) name:UIApplicationWillResignActiveNotification object:nil];
    self.view.tintColor=AccentInk();
    if(!self.preview)self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemClose target:self action:@selector(close)];
}
- (void)tableView:(UITableView *)t willDisplayFooterView:(UIView *)view forSection:(NSInteger)s {
    ((UITableViewHeaderFooterView *)view).textLabel.textColor=DetailInk();
}
- (void)tableView:(UITableView *)t willDisplayHeaderView:(UIView *)view forSection:(NSInteger)s {
    ((UITableViewHeaderFooterView *)view).textLabel.textColor=DetailInk();
}
- (void)close {[self dismissViewControllerAnimated:YES completion:nil];}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {return self.preview?MAX(1,self.changes.count):self.changes.count+2;}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    if(section>=self.changes.count)return self.preview?0:1;
    NSDictionary *change=self.changes[section];
    id text=change[@"text"][0];
    BOOL copy=!change[@"mirror"] && ([change[@"draft"] boolValue] || change[@"text"][1]==NSNull.null) && text!=NSNull.null && [text length];
    return 2+copy+!!(change[@"canAdd"]?:change[@"canApply"])+!!change[@"showID"];
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if(self.preview){
        NSString *summary=section?nil:self.previewNote?:@"Comparing sends no edits. Go back to sync or keep editing.";
        if(!self.changes.count)return [@"No differences in bullet text, order or completion to show.\n\n" stringByAppendingString:summary];
        NSArray *pair=self.changes[section][@"text"];
        if(pair[0]!=NSNull.null && pair[1]!=NSNull.null && [pair[0] compare:pair[1] options:NSLiteralSearch]!=NSOrderedSame && [LabPreview(pair[0]) compare:LabPreview(pair[1]) options:NSLiteralSearch]==NSOrderedSame){
            NSString *hidden=@"The hidden words differ. Tap each eye to compare both versions.";
            return summary?[summary stringByAppendingFormat:@"\n\n%@",hidden]:hidden;
        }
        return summary;
    }
    if(self.oldSnapshot && !section){
        NSString *summary=@"Both copies are on this device. The shared outline may have newer changes.";
        return self.syncStatus?[NSString stringWithFormat:@"Current copy: %@. %@",self.syncStatus,summary]:summary;
    }
    if(!self.changes.count && !section)return self.unsent?@"No unsent differences remain.":@"The two copies have the same text.";
    if(section>=self.changes.count)return nil;
    if(!self.unsent){
        NSString *heading=self.changes[section][@"intent"]?:@"Other differences";
        if(section)return heading;
        BOOL wording=NO,completion=NO;
        NSUInteger extra=0;
        for(NSDictionary *item in self.changes){
            if(item[@"text"][0]==NSNull.null)extra++;
            else if([item[@"draft"] boolValue])wording=YES;
            if(item[@"completion"])completion=YES;
        }
        NSString *summary=@"The text matches. Only locations differ.";
        if(wording)summary=@"Sync stopped. Some edits may already be saved. Check both copies before replacing text.";
        else if(completion)summary=@"Completion differs. Check both copies before changing the shared outline.";
        else if(extra)summary=[NSString stringWithFormat:@"Sync stopped. The shared copy has %lu extra %@. Your local copy is still available.",(unsigned long)extra,extra==1?@"bullet":@"bullets"];
        return [NSString stringWithFormat:@"%@\n\n%@",summary,heading];
    }
    NSString *count=self.changes.count>1?[NSString stringWithFormat:@"Difference %ld of %lu",(long)section+1,(unsigned long)self.changes.count]:nil;
    if(!section){
        NSString *next=self.viewingLocal?@"Local copy · Won’t sync":@"Shared copy · Local edits stayed here";
        NSString *intro=self.choiceResult?[self.choiceResult stringByAppendingFormat:@" %@",next]:next;
        return count?[intro stringByAppendingFormat:@"\n\n%@",count]:intro;
    }
    return count;
}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    if(section<self.changes.count && self.changes[section][@"removed"])return @"To put it back, mirror the original again in the shared copy.";
    if(section<self.changes.count && self.changes[section][@"canApply"])return @"Edit the same bullet in the shared copy. Review before syncing.";
    if(section<self.changes.count && self.changes[section][@"mirror"])return self.changes[section][@"undo"]?@"To remove it in the shared copy, tap the mirror, then More → Remove this mirror. The original stays.":@"A mirror links to the original bullet. It does not make a separate copy of its text.";
    if(section<self.changes.count && self.changes[section][@"undo"])return @"Undo removed this bullet only on this device. The shared copy still includes it.";
    if(section<self.changes.count && self.changes[section][@"originalID"] && self.changes[section][@"text"][1]==NSNull.null)return @"The original is gone. Copy your draft and paste it into a new bullet to keep it elsewhere.";
    if(section<self.changes.count && self.changes[section][@"alreadyAdded"])return @"A separate bullet with this text already exists in the same location in the shared copy.";
    if(section<self.changes.count && self.changes[section][@"hasDraft"])return @"Finish the existing Quick add draft in the shared copy first. Your unsent text stays here.";
    if(section<self.changes.count && self.changes[section][@"canAdd"])return [NSString stringWithFormat:@"Adds a new bullet at the end of “%@” after review. The original stays unchanged.",QuickAddPreview(self.changes[section][@"location"],48)];
    if(section<self.changes.count && self.changes[section][@"parentID"])return @"Quick add can’t use that destination right now. Copy your text to keep it elsewhere.";
    if(section<self.changes.count && [self.changes[section][@"move"] boolValue]){
        NSDictionary *change=self.changes[section];
        if(!self.unsent)return change[@"order"]?nil:change[@"shifted"]?@"Same parent in both copies. The order changed.":nil;
        if(change[@"text"][1]==NSNull.null)return @"This bullet is missing from the shared copy. Its text is still in the local copy.";
        if(change[@"shifted"])return @"Undo changed the order only on this device. Check the shared order before moving anything.";
        if(change[@"unsupported"])return @"Move can’t restore this exact position. Keep the local copy for reference.";
        if(![change[@"target"] length])return @"Check the destination in the shared copy before moving the bullet.";
        return [NSString stringWithFormat:@"To keep this location, move the bullet to %@ in the shared copy.",QuickAddPreview(change[@"target"],42)];
    }
    if(section<self.changes.count && self.unsent && self.changes[section][@"completion"]){
        NSString *action=[self.changes[section][@"completion"][0] boolValue]?@"complete":@"incomplete";
        return [NSString stringWithFormat:@"The local copy can’t sync. To keep this change, mark the bullet %@ in the shared copy.",action];
    }
    if(self.oldSnapshot && section>=self.changes.count)return section==self.changes.count?@"Switching clears Undo. Both copies stay saved.":@"Removes the reminder only. Your saved copy stays in Recovery Center. Nothing is sent.";
    if(section==self.changes.count)return @"Switching clears Undo. Your local copy stays in Recovery Center.";
    return section>self.changes.count?(self.viewingLocal?@"Stay in your local copy. You can compare again later.":@"Removes the reminder only. Your local copy stays in Recovery Center. Nothing is sent."):nil;
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)p {
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleDefault reuseIdentifier:nil];
    UIListContentConfiguration *line=cell.defaultContentConfiguration;
    if(p.section>=self.changes.count){
        line.text=p.section==self.changes.count?(self.viewingLocal?@"Open shared copy…":@"Open local copy…"):(self.viewingLocal?@"Review later":@"Mark as reviewed");line.textProperties.color=self.view.tintColor;
        if(self.oldSnapshot && p.section==self.changes.count)line.text=@"Open your saved copy…";
        line.textProperties.numberOfLines=0;
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else if(self.changes[p.section][@"showID"] && p.row==[self tableView:tableView numberOfRowsInSection:p.section]-1){
        line.image=[UIImage systemImageNamed:@"arrow.turn.down.right"];
        line.text=self.viewingLocal?@"Show in shared copy…":@"Show in shared copy";
        if(self.changes[p.section][@"mirror"])line.text=self.viewingLocal?@"Show mirror…":@"Show mirror";
        NSString *name=self.changes[p.section][@"showTitle"];
        if(name.length)line.text=[NSString stringWithFormat:@"Show “%@” in shared copy%@",name,self.viewingLocal?@"…":@""];
        line.textProperties.numberOfLines=0;line.textProperties.color=self.view.tintColor;
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else if(p.row==3){
        line.image=[UIImage systemImageNamed:@"square.and.pencil"];
        line.text=self.changes[p.section][@"canApply"]?@"Use on original bullet…":@"Add as new bullet…";
        line.textProperties.numberOfLines=0;line.textProperties.color=self.view.tintColor;
        line.textProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else if(p.row==2){
        BOOL copied=[self.copied isEqual:p];
        line.image=[UIImage systemImageNamed:copied?@"checkmark":@"doc.on.doc"];
        NSDictionary *change=self.changes[p.section];
        line.text=copied?@"Copied":self.unsent && [change[@"draft"] boolValue] && !change[@"alreadyAdded"]?@"Copy unsent text":@"Copy local text";
        if(self.preview && !copied)line.text=@"Copy text on this device";
        if(self.oldSnapshot && !copied)line.text=@"Copy text from your saved copy";
        line.textProperties.numberOfLines=0;
        line.textProperties.color=self.view.tintColor;
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else{
        NSDictionary *change=self.changes[p.section];
        id value=change[@"text"][p.row];
        BOOL draft=[change[@"draft"] boolValue],move=[change[@"move"] boolValue];
        line.text=p.row?@"Shared copy":!self.unsent?@"Your local copy":move?(draft?@"Text and location not sent":@"Location not sent"):@"Only on this device";
        if(self.preview)line.text=p.row?@"Latest shared version":change[@"queued"]?@"On this device · Not sent":@"On this device";
        NSString *linked=self.syncStatus?[@"Shared copy on this device · " stringByAppendingString:self.syncStatus]:@"Shared copy on this device";
        if(self.oldSnapshot)line.text=p.row?linked:@"Your saved copy";
        if(!p.row && change[@"alreadyAdded"])line.text=@"On this device · Also saved separately";
        line.textProperties.numberOfLines=0;
        if(change[@"completion"]){
            BOOL done=[change[@"completion"][p.row] boolValue];
            if(!self.preview && !self.oldSnapshot && !draft && !move && !p.row)line.text=self.unsent?@"On this device · Not sent":@"On this device";
            line.text=[line.text stringByAppendingString:done?@" · Completed":@" · Not completed"];
        }
        if(!p.row && change[@"undo"])line.text=@"Local copy";
        if(!self.preview && !self.unsent && !change[@"completion"] && self.viewingLocal==!p.row)line.text=[line.text stringByAppendingString:@" · Viewing"];
        if(!change[@"places"] && !p.row && change[@"location"])line.text=[line.text stringByAppendingFormat:@"\nIn %@",QuickAddPreview(change[@"location"],68)];
        if(change[@"places"] && value!=NSNull.null){
            line.text=[line.text stringByAppendingFormat:@" · In %@",QuickAddPreview(change[@"places"][p.row],68)];
            line.textProperties.numberOfLines=0;
        }
        line.textProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
        line.textProperties.color=!p.row && self.unsent && !change[@"alreadyAdded"]?WarningInk():DetailInk();
        line.secondaryText=value==NSNull.null?(p.row?@"Not in shared copy":@"Not in local copy"):[value length]?(change[@"caption"]?:value):@"Empty bullet";
        if(!p.row && change[@"undo"])line.secondaryText=change[@"mirror"]?@"Mirror removed by Undo":@"Bullet removed by Undo";
        if(change[@"removed"] && p.row)line.secondaryText=@"Removed";
        if(change[@"order"])line.secondaryText=change[@"order"][p.row];
        if(value!=NSNull.null&&[value length]&&![value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)line.secondaryText=@"Whitespace only";
        line.secondaryTextProperties.color=UIColor.labelColor;
        line.secondaryTextProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
        line.secondaryTextProperties.numberOfLines=0;
        cell.selectionStyle=UITableViewCellSelectionStyleNone;
        if(change[@"completion"] && !draft){
            cell.isAccessibilityElement=YES;
            cell.accessibilityLabel=[NSString stringWithFormat:@"%@, %@",line.text,LabPreview(line.secondaryText)];
            if(p.row && [value compare:change[@"text"][0] options:NSLiteralSearch]==NSOrderedSame)line.secondaryText=nil;
        }
        if(!change[@"mirror"] && p.row && value!=NSNull.null && [value length] && ![value isEqual:change[@"text"][0]]){
            UIButton *copy=[UIButton buttonWithType:UIButtonTypeSystem];copy.frame=CGRectMake(0,0,44,44);
            [copy setImage:[UIImage systemImageNamed:@"doc.on.doc"] forState:UIControlStateNormal];
            copy.accessibilityLabel=self.oldSnapshot?[@"Copy text from the " stringByAppendingString:linked.lowercaseString]:@"Copy shared text";
            if(self.preview)copy.accessibilityLabel=@"Copy latest shared text";
            if([self.copied isEqual:p])[copy setImage:[UIImage systemImageNamed:@"checkmark"] forState:UIControlStateNormal];
            __weak LabDifferencesPage *owner=self;
            [copy addAction:[UIAction actionWithHandler:^(UIAction *a){LabCopy(owner,value,^{[owner copyValue:value at:p];});}] forControlEvents:UIControlEventTouchUpInside];
            cell.accessoryView=copy;
        }
        LabReveal(cell,line,NO,self.oldSnapshot?(p.row?linked.lowercaseString:@"your saved copy"):(p.row?@"shared copy":@"local copy"));
    }
    cell.contentConfiguration=line;return cell;
}
- (void)copyValue:(NSString *)value at:(NSIndexPath *)path {
    UIPasteboard.generalPasteboard.string=value;
    NSIndexPath *prior=self.copied;self.copied=path;
    [self.tableView reloadRowsAtIndexPaths:prior && ![prior isEqual:path]?@[prior,path]:@[path] withRowAnimation:UITableViewRowAnimationNone];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Copied");
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)path {
    [tableView deselectRowAtIndexPath:path animated:YES];
    if(path.section<self.changes.count){
        NSString *identifier=self.changes[path.section][@"showID"];
        if(identifier && path.row==[self tableView:tableView numberOfRowsInSection:path.section]-1){
            NSString *source=self.changes[path.section][@"sourceId"];
            void (^show)(void)=^{[self dismissViewControllerAnimated:YES completion:^{self.showShared(identifier,source,nil);}];};
            if(!self.viewingLocal){show();return;}
            UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Show in shared copy?" message:@"Switching clears Undo. Both copies stay saved. Nothing will be sent." preferredStyle:UIAlertControllerStyleAlert];
            [ask addAction:[UIAlertAction actionWithTitle:@"Stay here" style:UIAlertActionStyleCancel handler:nil]];
            [ask addAction:[UIAlertAction actionWithTitle:source?@"Show mirror":@"Show bullet" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){show();}]];
            [self presentViewController:ask animated:YES completion:nil];return;
        }
        if(path.row==2){
            NSString *text=self.changes[path.section][@"text"][0];
            LabCopy(self,text,^{[self copyValue:text at:path];});
        }
        if(path.row==3){
            NSDictionary *change=self.changes[path.section];
            if(change[@"canApply"]){
                NSString *detail=self.viewingLocal?@"Switching to the shared copy clears Undo. Both copies stay saved. You can undo this edit before syncing.":@"You can undo this edit before syncing.";
                UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Use your wording on the original?" message:[detail stringByAppendingString:@" Nothing is sent now."] preferredStyle:UIAlertControllerStyleAlert];
                [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
                [ask addAction:[UIAlertAction actionWithTitle:@"Use wording" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
                    [self dismissViewControllerAnimated:YES completion:^{self.showShared(change[@"originalID"],nil,change[@"text"]);}];
                }]];
                [self presentViewController:ask animated:YES completion:nil];return;
            }
            void (^open)(void)=^{[self dismissViewControllerAnimated:YES completion:^{self.rescue(change);}];};
            if(!self.viewingLocal){open();return;}
            UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Open Quick add in the shared copy?" message:@"Review the text and destination first. Switching clears Undo. Both copies stay saved." preferredStyle:UIAlertControllerStyleAlert];
            [ask addAction:[UIAlertAction actionWithTitle:@"Stay here" style:UIAlertActionStyleCancel handler:nil]];
            [ask addAction:[UIAlertAction actionWithTitle:@"Open Quick add" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){open();}]];
            [self presentViewController:ask animated:YES completion:nil];
        }
        return;
    }
    if(path.section>self.changes.count){
        if(self.viewingLocal || !self.changes.count){if(!self.viewingLocal)self.reviewed();[self close];return;}
        UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Stop reminding you?" message:@"This won’t send or merge any edits. Your saved copy stays in Recovery Center." preferredStyle:UIAlertControllerStyleAlert];
        [ask addAction:[UIAlertAction actionWithTitle:@"Keep reminder" style:UIAlertActionStyleCancel handler:nil]];
        [ask addAction:[UIAlertAction actionWithTitle:@"Mark as reviewed" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){self.reviewed();[self close];}]];
        [self presentViewController:ask animated:YES completion:nil];return;
    }
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:self.oldSnapshot?@"Open your saved copy?":self.viewingLocal?@"Open shared copy?":@"Open local copy?" message:@"You’ll lose Undo history for this session. Both copies stay saved." preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Stay here" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:@"Switch copies" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        [self dismissViewControllerAnimated:YES completion:self.visit];
    }]];
    [self presentViewController:ask animated:YES completion:nil];
}
@end

@interface LabReview : UITableViewController <NSURLSessionTaskDelegate,UIAdaptivePresentationControllerDelegate>
@property(nonatomic,copy) void (^resumeEditor)(void);
@property(nonatomic,copy) NSDictionary *input;
@property(nonatomic,copy) BOOL (^install)(NSData *,NSString *,BOOL);
@property(nonatomic,copy) BOOL (^persistRequest)(NSDictionary *,NSDictionary *);
@property(nonatomic,copy) NSString *moveSummary;
@property(nonatomic) uint64_t captionBook;
@property(nonatomic) BOOL outdent;
@property(nonatomic) BOOL inserting;
@property(nonatomic) BOOL laterEdits;
@property(nonatomic) BOOL retrying;
@property(nonatomic,copy) NSDictionary *checkingChoice;
@property(nonatomic,copy) NSArray *drafts;
@property(nonatomic,copy) NSArray *steps;
@property(nonatomic,copy) void (^expired)(void);
@property(nonatomic) BOOL needsReopen;
@property(nonatomic) BOOL peerChanged;
@end
@implementation LabReview {
    NSDictionary *conflict;
    NSString *error;
    NSString *notice;
    BOOL sending,reopen,rechecked;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    reopen=self.needsReopen;
    UINavigationBarAppearance *header=[UINavigationBarAppearance new];[header configureWithOpaqueBackground];
    header.backgroundColor=UIColor.systemGroupedBackgroundColor;
    self.navigationItem.standardAppearance=header;self.navigationItem.scrollEdgeAppearance=header;
    [NSNotificationCenter.defaultCenter addObserver:self.tableView selector:@selector(reloadData) name:UIApplicationWillResignActiveNotification object:nil];
    self.view.tintColor=AccentInk();
    self.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel target:self action:@selector(cancel)];
    [self render];
}
- (void)cancel {if(!sending)[self dismissViewControllerAnimated:YES completion:self.resumeEditor];}
- (void)presentationControllerDidDismiss:(UIPresentationController *)controller {if(self.resumeEditor)self.resumeEditor();}
- (BOOL)matchingPreviews {
    return conflict && conflict[@"server"]!=NSNull.null && [conflict[@"mine"] compare:conflict[@"server"] options:NSLiteralSearch]!=NSOrderedSame &&
        [QuickAddPreview(LabCaption(self.captionBook,conflict[@"mine"]),54) isEqual:QuickAddPreview(LabCaption(self.captionBook,conflict[@"server"]),54)];
}
- (BOOL)orderedReview {return !reopen && !conflict && (self.steps.count || self.drafts.count);}
- (BOOL)deletedBullet {return conflict[@"server"]==NSNull.null;}
- (BOOL)removingMirror {return [self.steps.firstObject[@"kind"] isEqual:@"removeMirror"];}
- (NSString *)privateWording {
    if(!conflict || !self.laterEdits)return nil;
    for(NSDictionary *change in self.drafts){
        NSString *key=change[@"draftID"];
        if(key && [conflict[@"note"] isKindOfClass:NSString.class] && [key compare:conflict[@"note"] options:NSLiteralSearch]==NSOrderedSame)
            return change[@"text"][1]==NSNull.null?nil:change[@"text"][1];
    }
    return nil;
}
- (void)tableView:(UITableView *)t willDisplayHeaderView:(UIView *)view forSection:(NSInteger)s {
    ((UITableViewHeaderFooterView *)view).textLabel.textColor=DetailInk();
}
- (void)tableView:(UITableView *)t willDisplayFooterView:(UIView *)view forSection:(NSInteger)s {
    ((UITableViewHeaderFooterView *)view).textLabel.textColor=Palette(0x515151,0xc6c6c6);
}
- (void)sendSteps {if(!sending && [self orderedReview])[self sendChoice:nil];}
- (void)viewWillAppear:(BOOL)animated {
    [super viewWillAppear:animated];[self render];
}
- (void)comparePeer {
    if(sending || conflict || (self.retrying && !reopen))return;
    sending=YES;[self render];self.title=@"Comparing…";
    NSURLSession *session=[NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration delegate:self delegateQueue:NSOperationQueue.mainQueue];
    [[session dataTaskWithRequest:LabRequest(@{@"client":@"ios",@"action":@"open"}) completionHandler:^(NSData *data,NSURLResponse *response,NSError *failure){
        self->sending=NO;[self render];
        if(!self.view.window || self.navigationController.topViewController!=self)return;
        id reply=!failure && [(NSHTTPURLResponse *)response statusCode]==200 && data.length && data.length<=67108864?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
        NSData *wire=[reply isKindOfClass:NSDictionary.class] && [reply[@"state"] isEqual:@"ready"] && [reply[@"nodes"] isKindOfClass:NSArray.class]?[NSJSONSerialization dataWithJSONObject:reply[@"nodes"] options:0 error:nil]:nil;
        uint64_t h=wire.length?blood_ios_from_json(wire.bytes,wire.length):0;
        NSArray *local=LabComparisonRows(self.captionBook),*shared=h?LabComparisonRows(h):nil;
        NSArray *changes=LabDifferences(local,shared,nil,self->reopen?nil:self.steps);
        if(h)blood_ios_drop_book(h);
        if(!changes){self->error=@"Couldn’t compare right now. Comparing sends no edits. Try Compare again.";[self render];return;}
        self->error=nil;
        // A peer can change the wording of a bullet we only checked off.
        // Match both the physical ID and the field that differs.
        NSMutableSet *texts=[NSMutableSet set],*checks=[NSMutableSet set];
        for(NSDictionary *step in self->reopen?nil:self.steps){
            NSData *key=[step[@"id"] dataUsingEncoding:NSUTF8StringEncoding];
            if(!key)continue;
            if([step[@"kind"] isEqual:@"text"])[texts addObject:key];
            if([step[@"kind"] isEqual:@"complete"])[checks addObject:key];
            if([step[@"kind"] isEqual:@"split"]){
                NSData *source=[step[@"sourceId"] dataUsingEncoding:NSUTF8StringEncoding];
                if(source && !step[@"firstChild"])[texts addObject:source];
                [texts addObject:key];
            }
        }
        for(NSMutableDictionary *change in changes)if((change[@"draftID"] && [texts containsObject:[change[@"draftID"] dataUsingEncoding:NSUTF8StringEncoding]]) ||
            (change[@"completionID"] && [checks containsObject:[change[@"completionID"] dataUsingEncoding:NSUTF8StringEncoding]]))change[@"queued"]=@YES;
        LabDifferencesPage *page=[[LabDifferencesPage alloc] initWithStyle:UITableViewStyleInsetGrouped];
        page.preview=YES;page.viewingLocal=YES;page.changes=changes;
        if(self->reopen){
            page.previewNote=@"This local copy won’t sync.";
            for(NSDictionary *step in self.input[@"commands"])if([step[@"kind"] isEqual:@"mirror"] && step[@"id"] && !LabRow(local,step[@"id"]) && !LabRow(shared,step[@"id"])){
                page.previewNote=[page.previewNote stringByAppendingString:@" Neither copy has the earlier mirror."];
                break;
            }
        }
        [self.navigationController setToolbarHidden:YES animated:NO];
        [self.navigationController pushViewController:page animated:YES];
    }] resume];
    [session finishTasksAndInvalidate];
}
- (void)render {
    self.title=sending?(reopen?@"Opening…":@"Syncing…"):reopen?@"Local edits":conflict?@"Choose shared text":self.retrying?@"Sync unconfirmed":self.input[@"base"]?@"Sync test outline":@"Shared test outline";
    if(!sending && self.deletedBullet)self.title=@"Bullet deleted";
    else if(!sending && conflict && ![conflict[@"canKeep"] boolValue])self.title=@"Review shared text";
    if(self.removingMirror && !sending && !reopen && !self.retrying)self.title=@"Remove mirror";
    self.navigationItem.leftBarButtonItem.enabled=!sending;
    BOOL compare=!conflict && (reopen || (self.peerChanged && !self.retrying));
    self.navigationItem.rightBarButtonItem=compare && ![self orderedReview]?[[UIBarButtonItem alloc] initWithTitle:@"Compare" style:UIBarButtonItemStylePlain target:self action:@selector(comparePeer)]:nil;
    self.navigationItem.rightBarButtonItem.enabled=!sending;
    self.navigationController.modalInPresentation=sending;
    [self.navigationController setToolbarHidden:self.deletedBullet || (!conflict && ![self orderedReview]) animated:NO];
    self.tableView.contentInset=UIEdgeInsetsMake(0,0,[self orderedReview]?20:0,0);
    if([self orderedReview]){
        UIToolbarAppearance *surface=[UIToolbarAppearance new];[surface configureWithOpaqueBackground];
        surface.backgroundColor=UIColor.systemGroupedBackgroundColor;
        self.navigationController.toolbar.standardAppearance=surface;
        self.navigationController.toolbar.scrollEdgeAppearance=surface;
        NSString *label=[NSString stringWithFormat:@"%@ %lu %@%@",self.retrying?@"Retry":@"Sync",(unsigned long)self.steps.count,self.laterEdits?@"earlier ":@"",self.steps.count==1?@"change":@"changes"];
        if(!self.steps.count || self.checkingChoice)label=@"Check again";
        if(self.removingMirror)label=self.retrying?@"Try removal again":@"Remove mirror";
        UIBarButtonItem *send=[[UIBarButtonItem alloc] initWithTitle:label style:UIBarButtonItemStyleDone target:self action:@selector(sendSteps)];
        UIBarButtonItem *primary=send;
        if(compare){
            primary=[[UIBarButtonItem alloc] initWithTitle:@"Compare copies" style:UIBarButtonItemStyleDone target:self action:@selector(comparePeer)];
            send.style=UIBarButtonItemStylePlain;
            self.navigationItem.rightBarButtonItem=send;
        }
        if(@available(iOS 26.0,*))primary.style=UIBarButtonItemStyleProminent;
        primary.tintColor=InlineRGB(0x075eb8);primary.enabled=send.enabled=!sending;
        if(self.removingMirror && !self.retrying)send.tintColor=compare?UIColor.systemRedColor:InlineRGB(0xb42318);
        self.toolbarItems=@[[UIBarButtonItem flexibleSpaceItem],primary,[UIBarButtonItem flexibleSpaceItem]];
    }else if(conflict && !self.deletedBullet){
        UISheetPresentationController *sheet=self.navigationController.sheetPresentationController;
        [sheet animateChanges:^{sheet.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;}];
        NSMutableArray *choices=[NSMutableArray array];
        if([conflict[@"canKeep"] boolValue])
            [choices addObject:[[UIBarButtonItem alloc] initWithTitle:self.laterEdits?@"Use earlier edit":@"Keep mine" style:UIBarButtonItemStylePlain target:self action:@selector(choose:)]];
        [choices addObject:[UIBarButtonItem flexibleSpaceItem]];
        UIBarButtonItem *shared=[[UIBarButtonItem alloc] initWithTitle:@"Keep shared text" style:UIBarButtonItemStylePlain target:self action:@selector(choose:)];
        shared.tag=1;[choices addObject:shared];
        for(UIBarButtonItem *button in choices)button.enabled=!sending;
        self.toolbarItems=choices;
    }
    [self.tableView reloadData];
    [self.tableView setContentOffset:CGPointMake(0,-self.tableView.adjustedContentInset.top) animated:NO];
}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)tableView {
    if(conflict)return ([self privateWording]?3:2)+self.deletedBullet;
    return [self orderedReview] && self.steps.count && self.drafts.count?3:2;
}
- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    if([self orderedReview])return !section?1:section==1 && self.drafts.count?self.drafts.count:self.steps.count;
    if(self.deletedBullet && !section && [self privateWording] && [conflict[@"mine"] length])return 2;
    return reopen && section==1?2:1;
}
- (NSString *)tableView:(UITableView *)tableView titleForHeaderInSection:(NSInteger)section {
    if(section && [self orderedReview]){
        if(section==1 && self.drafts.count)return @"Only on this device · Won’t be sent";
        if(self.checkingChoice)return sending?@"Checking the synced version…":@"Your choice · Not confirmed";
        if(self.retrying)return self.laterEdits?@"Earlier changes to confirm":@"Changes to confirm";
        if(self.peerChanged && !sending && !error)return self.steps.count==1?@"Your unsent change":@"Your unsent changes";
        return self.steps.count==1 || !self.input[@"commands"]?@"Will sync":@"Will sync in order";
    }
    if(!conflict)return nil;
    if(self.deletedBullet && section==[self numberOfSectionsInTableView:tableView]-1)return nil;
    if(self.deletedBullet && section==2)return @"Newer draft · Only on this device";
    if(section==2)return @"Only on this device · Won’t be sent";
    if(section)return @"Shared outline";
    NSString *title=self.laterEdits?@"Earlier edit you sent":@"On this device";
    if(self.deletedBullet && [self privateWording])title=@"Earlier edit · Delivery unconfirmed";
    NSDictionary *row=LabRow(self.input[@"nodes"],conflict[@"note"]);
    if(row){
        NSString *location=LabLocation(self.input[@"nodes"],row,NO,NO);
        title=[NSString stringWithFormat:@"In %@\n\n%@",QuickAddPreview(LabCaption(self.captionBook,location),50),title];
    }
    if([self matchingPreviews]){
        BOOL masked=[LabPreview(conflict[@"mine"]) compare:LabPreview(conflict[@"server"]) options:NSLiteralSearch]==NSOrderedSame;
        title=[(masked?@"The hidden words differ. Tap each eye to compare both versions.":@"The previews match. Check formatting or the end of each version.") stringByAppendingFormat:@"\n\n%@",title];
    }
    return notice?[notice stringByAppendingFormat:@"\n\n%@",title]:title;
}
- (NSString *)tableView:(UITableView *)tableView titleForFooterInSection:(NSInteger)section {
    if(!conflict && !section)return @"This test uses sample data on a local server. Nothing goes to your Dotflowy account.";
    if(self.deletedBullet && !section && [self privateWording] && [conflict[@"mine"] length])return @"This earlier edit may be lost if you keep the bullet deleted.";
    if(conflict && section==([self privateWording]?2:1)){
        if(self.deletedBullet)return [self privateWording]?@"Your draft won’t be sent.":@"Your text stays in the local copy. Other bullets may already have synced.";
        NSString *reason=[conflict[@"canKeep"] boolValue]?@"This bullet changed in both places.":@"You can’t replace this shared text.";
        if(!self.laterEdits && [conflict[@"canKeep"] boolValue])return [reason stringByAppendingString:@" Choose which text to keep in the shared outline. You can copy either version first. Other bullets may already have synced. New edits here won’t be sent."];
        return [reason stringByAppendingString:self.laterEdits?@" Other bullets may already have synced. Your newer edits stay here for comparison.":@" Other bullets may already have synced. Copy your text before continuing. New edits here won’t be sent."];
    }
    return nil;
}
- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)index {
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleDefault reuseIdentifier:nil];
    UIListContentConfiguration *line=cell.defaultContentConfiguration;
    BOOL sequence=[self orderedReview];
    // Keep the decision after the text, even when Dynamic Type fills the sheet.
    BOOL deletionAction=self.deletedBullet && (index.row || index.section==[self numberOfSectionsInTableView:tableView]-1);
    BOOL action=deletionAction || (!sequence && !conflict && index.section==1);
    if(deletionAction){
        line.text=index.row?@"Copy earlier edit":@"Keep deleted…";
        if(index.row){
            if(UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))line.text=@"Copy\nearlier edit";
            else line.image=[UIImage systemImageNamed:@"doc.on.doc"];
            if(![LabPreview(conflict[@"mine"]) isEqual:conflict[@"mine"]])line.secondaryText=@"Includes hidden text";
        }
        line.textProperties.color=sending?UIColor.secondaryLabelColor:self.view.tintColor;
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else if(action){
        line.text=reopen?(index.row?@"Open latest shared copy":@"Keep viewing your local copy"):self.retrying?@"Check again":error?@"Try again":self.input[@"base"]?@"Check for changes":@"Open test outline";
        line.textProperties.color=sending?UIColor.secondaryLabelColor:self.view.tintColor;
        cell.accessibilityTraits|=UIAccessibilityTraitButton;
    }else if(sequence && index.section==1 && self.drafts.count){
        NSDictionary *change=self.drafts[index.row];
        line.text=change[@"currentLocation"]?[@"In " stringByAppendingString:QuickAddPreview(change[@"currentLocation"],60)]:@"Newer edit";
        if([change[@"draft"] boolValue] && change[@"text"][1]!=NSNull.null){
            NSString *before=change[@"text"][0];
            NSString *label=before.length?[NSString stringWithFormat:@"Newer draft for “%@”",QuickAddPreview(LabPreview(before),48)]:@"Newer draft for an empty bullet";
            line.text=change[@"currentLocation"]?[label stringByAppendingFormat:@"\n%@",line.text]:label;
        }
        line.textProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
        line.textProperties.color=DetailInk();
        if(change[@"text"][1]==NSNull.null){
            line.text=@"Removed on this device";
            line.secondaryText=change[@"text"][0];
            if(change[@"mirror"])line.secondaryText=[line.secondaryText stringByAppendingString:@"\nRetry won’t remove it from the shared copy."];
        }else line.secondaryText=change[@"text"][1];
        if(change[@"completion"])line.text=[line.text stringByAppendingString:[change[@"completion"][1] boolValue]?@" · Completed":@" · Not completed"];
        if(change[@"places"])line.secondaryText=[line.secondaryText stringByAppendingFormat:@"\nIn %@",change[@"places"][1]];
        if(change[@"order"]){line.text=@"Order after Undo";line.secondaryText=change[@"order"][1];}
        line.secondaryTextProperties.color=UIColor.labelColor;
        line.secondaryTextProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    }else if(sequence && index.section){
        NSUInteger number=index.row+1;
        NSDictionary *step=self.steps[number-1];
        BOOL text=[step[@"kind"] isEqual:@"text"];
        BOOL split=[step[@"kind"] isEqual:@"split"];
        NSString *kind=text?@"Edit text":[step[@"kind"] isEqual:@"insert"]?@"Quick add":split?@"Split bullet":self.outdent?@"Outdent":@"Move";
        if(step[@"firstChild"])kind=@"Add first child";
        if(step[@"completed"])kind=[step[@"completed"] boolValue]?@"Complete":@"Mark incomplete";
        line.text=self.steps.count==1?kind:[NSString stringWithFormat:@"%lu. %@",(unsigned long)number,kind];
        line.textProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
        line.textProperties.color=DetailInk();
        NSString *format=self.peerChanged && !self.input[@"commands"]?@"Last synced\n%@\n\nOn this device\n%@":@"Before\n%@\n\nAfter\n%@";
        line.secondaryText=text?[NSString stringWithFormat:format,[step[@"before"] length]?step[@"before"]:@"Empty bullet",[step[@"text"] length]?step[@"text"]:@"Empty bullet"]:self.moveSummary;
        NSDictionary *pick=self.checkingChoice;
        if(text && pick[@"server"] && step[@"id"] && [step[@"id"] compare:pick[@"note"] options:NSLiteralSearch]==NSOrderedSame){
            if(pick[@"server"]==NSNull.null){
                line.text=@"Shared outline";line.secondaryText=@"Keep bullet deleted";
            }else{
                line.text=[pick[@"mine"] boolValue]?@"Replacement":@"Keep shared text";
                NSString *server=[pick[@"server"] length]?pick[@"server"]:@"Empty bullet";
                line.secondaryText=[pick[@"mine"] boolValue]?[NSString stringWithFormat:@"Synced when you chose\n%@\n\nYour choice\n%@",server,[pick[@"expected"] length]?pick[@"expected"]:@"Empty bullet"]:[@"Your choice\n" stringByAppendingString:server];
            }
        }
        if(step[@"completed"]){
            line.secondaryText=[step[@"before"] length]?step[@"before"]:@"Empty bullet";
        }
        if(step[@"beforeId"] || step[@"sourceId"]){
            NSString *(^name)(id)=^NSString *(id identifier){
                for(NSUInteger i=number;i<self.steps.count;i++){
                    NSDictionary *later=self.steps[i];
                    if([later[@"kind"] isEqual:@"text"] && [later[@"id"] isEqual:identifier])return QuickAddPreview(LabCaption(self.captionBook,later[@"before"]),38);
                }
                return QuickAddPreview(LabCaption(self.captionBook,LabRow(self.input[@"nodes"],identifier)[@"text"]?:@"Home"),38);
            };
            if(self.removingMirror){
                line.text=@"Remove from shared copy";
                line.secondaryText=self.moveSummary;
            }else if(step[@"firstChild"]){
                line.secondaryText=[NSString stringWithFormat:@"Under “%@”",name(step[@"sourceId"])];
            }else if(split){
                // A subsequent indent can change the new row's final parent.
                NSString *original=[step[@"leftText"] stringByAppendingString:step[@"text"]];
                NSString *left=[step[@"leftText"] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
                NSString *right=[step[@"text"] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
                line.text=[line.text stringByAppendingFormat:@" · %@",QuickAddPreview(LabCaption(self.captionBook,original),38)];
                line.secondaryText=[NSString stringWithFormat:@"• %@\n• %@",left.length?left:[step[@"leftText"] length]?@"Whitespace only":@"Empty bullet",right.length?right:[step[@"text"] length]?@"Whitespace only":@"Empty bullet"];
            }else if(step[@"sourceId"]){
                line.text=self.steps.count==1?@"Create mirror":[NSString stringWithFormat:@"%lu. Create mirror",(unsigned long)number];
                line.secondaryText=[NSString stringWithFormat:@"Mirror “%@” in %@",name(step[@"sourceId"]),name(step[@"parentId"])];
            }else if(step[@"beforeId"]==NSNull.null){
                line.secondaryText=[NSString stringWithFormat:@"Indent “%@” under “%@”",name(step[@"id"]),name(step[@"to"])];
            }else{
                line.text=[line.text stringByAppendingFormat:@" · %@",name(step[@"to"])];
                line.secondaryText=[NSString stringWithFormat:@"“%@” above “%@”",name(step[@"id"]),name(step[@"beforeId"])];
            }
        }
        if([step[@"kind"] isEqual:@"insert"]){
            NSString *parent=LabRow(self.input[@"nodes"],step[@"parentId"])[@"text"];
            for(NSUInteger i=number-1;i>0;i--){
                NSDictionary *prior=self.steps[i-1];
                if(prior[@"text"] && [prior[@"id"] isEqual:step[@"parentId"]]){parent=prior[@"text"];break;}
            }
            line.secondaryText=[NSString stringWithFormat:@"Add “%@” to %@",step[@"text"],QuickAddPreview(LabPreview(parent),48)];
        }
        line.secondaryTextProperties.color=UIColor.labelColor;
        line.secondaryTextProperties.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    }else if(conflict){
        id text=index.section==2?[self privateWording]:conflict[index.section?@"server":@"mine"];
        line.text=text==NSNull.null?@"Bullet deleted":[text length]?text:@"Empty bullet";
        if(text==NSNull.null)line.image=[UIImage systemImageNamed:@"trash"];
        else if(![text length])line.textProperties.color=UIColor.secondaryLabelColor;
        else if(!self.deletedBullet || index.section || ![self privateWording]){
            if(![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)line.secondaryText=@"Whitespace only";
            UIButton *copy=[UIButton buttonWithType:UIButtonTypeSystem];
            copy.frame=CGRectMake(0,0,44,44);
            copy.accessibilityLabel=index.section==2?@"Copy newer draft":index.section?@"Copy shared text":self.laterEdits?@"Copy earlier edit":@"Copy my text";
            if(![LabPreview(text) isEqual:text])copy.accessibilityHint=@"Asks before copying hidden text.";
            [copy setImage:[UIImage systemImageNamed:@"doc.on.doc"] forState:UIControlStateNormal];
            __weak LabReview *owner=self;
            [copy addAction:[UIAction actionWithHandler:^(UIAction *a){
                UIButton *sender=a.sender;
                LabCopy(owner,text,^{
                    UIPasteboard.generalPasteboard.string=text;
                    [sender setImage:[UIImage systemImageNamed:@"checkmark"] forState:UIControlStateNormal];
                    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Copied");
                });
            }] forControlEvents:UIControlEventTouchUpInside];
            cell.accessoryView=copy;
        }
    }else{
        line.text=error?@"Your edits are on this device":self.input[@"base"]?@"Check the shared outline":@"Try editing together";
        line.secondaryText=error?:@"The new version opens as a separate copy. You can return to this one in Recovery Center. Switching clears Undo.";
        if(self.retrying && !reopen){
            line.text=@"Your edits are on this device";
            NSString *detail=self.laterEdits?@"Earlier edits may have synced. Retrying won’t apply them twice. Newer edits stay here for review after sync.":@"Some or all changes may have synced. Retrying won’t apply them twice. When sync finishes, the shared copy opens and Undo clears.";
            if(self.checkingChoice){
                line.text=rechecked?@"Still couldn’t confirm your choice":@"Couldn’t confirm your choice";
                NSString *picked=!self.checkingChoice[@"note"]?@"Check the shared copy.":[self.checkingChoice[@"mine"] boolValue]?@"You chose to replace the shared text.":self.checkingChoice[@"expected"]==NSNull.null?@"You chose to keep the bullet deleted.":@"You chose to keep the shared text.";
                detail=[picked stringByAppendingString:self.laterEdits?@" Checking won’t repeat that choice. Newer edits stay on this device.":@" Checking won’t repeat that choice. Opening the shared copy clears Undo."];
            }else if(!self.steps.count){
                line.text=@"Couldn’t confirm the latest version";
                detail=self.laterEdits?@"Checking again won’t send your edits. You can compare both copies afterward.":@"No edits to send. Opening the shared copy clears Undo.";
            }
            if(self.removingMirror){
                line.text=self.laterEdits?@"Your newer edits won’t sync yet":@"The mirror may already be gone";
                detail=self.laterEdits?@"Retry sends only the earlier removal. You’ll stay here with your edits and the mirror. Review your wording separately.":@"Retry sends the same removal, then opens the shared copy and clears Undo. The original stays.";
            }
            line.secondaryText=error?[NSString stringWithFormat:@"%@\n%@",error,detail]:detail;
        }else if(self.steps.count && !self.input[@"commands"] && !error){
            line.image=[UIImage systemImageNamed:@"text.alignleft"];
            line.text=@"Review text changes";
            line.secondaryText=@"Only the final wording of each bullet will sync. Opening the shared copy clears Undo.";
        }else if(self.moveSummary && !error){
            BOOL single=self.steps.count==1;
            BOOL wording=NO;
            for(NSDictionary *step in self.steps)if([step[@"kind"] isEqual:@"text"])wording=YES;
            line.image=[UIImage systemImageNamed:self.steps.count>1?@"list.number":self.steps.firstObject[@"completed"]?@"checklist":self.inserting?@"square.and.pencil":self.outdent?@"decrease.indent":@"folder"];
            line.text=self.steps.count?(single?@"Review change":@"Review changes in order"):self.moveSummary;
            if(single)line.secondaryText=@"Opening the shared copy clears Undo. Your local copy stays saved.";
            else line.secondaryText=wording?@"Changes sync in order, including earlier wording, and may stop partway. Opening the shared copy clears Undo.":@"Sync can stop partway. Opening the shared copy clears Undo.";
            if(single && ([self.steps.firstObject[@"kind"] isEqual:@"mirror"] || [self.steps.firstObject[@"kind"] isEqual:@"removeMirror"]))line.image=[UIImage systemImageNamed:@"square.on.square"];
            else if(single && [self.steps.firstObject[@"kind"] isEqual:@"split"])line.image=[UIImage systemImageNamed:@"rectangle.split.2x1"];
            if(self.removingMirror){
                line.text=@"Remove from the shared copy?";
                line.secondaryText=@"The original, its children and other mirrors stay. This opens the shared copy and clears Undo. To put it back, mirror the original again.";
            }
        }
        if(self.peerChanged && !self.retrying && !error && !reopen){
            line.text=@"The shared outline changed";
            if(self.steps.count && !self.input[@"commands"] && !sending)
                line.secondaryText=@"Compare without sending edits. If you both changed the same bullet, Sync will ask which text to keep. Opening the shared copy clears Undo.";
            else line.secondaryText=[@"Compare without sending edits.\n\n" stringByAppendingString:line.secondaryText];
        }
        if(!reopen && !self.checkingChoice)for(NSDictionary *step in self.steps){
            NSString *text=step[@"text"];
            if(text && ![text isEqual:LabPreview(text)]){line.secondaryText=[line.secondaryText stringByAppendingString:@" Sync includes hidden spoilers."];break;}
        }
        line.secondaryTextProperties.color=DetailInk();
        if(reopen){
            line.image=[UIImage systemImageNamed:@"exclamationmark.circle"];line.imageProperties.tintColor=UIColor.systemOrangeColor;
            line.text=@"Sync stopped";
            NSString *status=self.retrying?@"Some earlier edits may have synced. ":@"";
            if(self.laterEdits)status=[status stringByAppendingString:@"Your newer edits weren’t sent. "];
            line.secondaryText=[status stringByAppendingString:@"Your local copy stays on this device. Compare before switching. Switching sends no edits and clears Undo."];
            if(error)line.secondaryText=[error stringByAppendingFormat:@"\n\n%@",line.secondaryText];
        }
    }
    line.textProperties.numberOfLines=line.secondaryTextProperties.numberOfLines=0;
    if(conflict || (sequence && index.section))LabReveal(cell,line,conflict!=nil,conflict?(index.section==2?@"newer wording":index.section?@"shared text":self.laterEdits?@"earlier edit":@"my text"):@"this change");
    cell.contentConfiguration=line;
    if(!action||sending)cell.selectionStyle=UITableViewCellSelectionStyleNone;
    return cell;
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
    completionHandler(nil);
}
- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)index {
    if(self.deletedBullet && index.row && !sending){
        [tableView deselectRowAtIndexPath:index animated:YES];
        NSString *text=conflict[@"mine"];
        LabCopy(self,text,^{
            UIPasteboard.generalPasteboard.string=text;
            [tableView cellForRowAtIndexPath:index].accessoryType=UITableViewCellAccessoryCheckmark;
            UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Earlier edit copied");
        });return;
    }
    if(self.deletedBullet && index.section==[self numberOfSectionsInTableView:tableView]-1){
        [tableView deselectRowAtIndexPath:index animated:YES];
        [self choose:nil];return;
    }
    if(sending||conflict||[self orderedReview]||index.section!=1)return;
    [tableView deselectRowAtIndexPath:index animated:YES];
    if(reopen&&!index.row){[self cancel];return;}
    [self sendChoice:nil];
}
- (void)choose:(UIBarButtonItem *)sender {
    if(!conflict||sending)return;
    BOOL deleted=self.deletedBullet, mine=!deleted && sender.tag==0;
    NSString *message=mine?@"Your text will replace the synced version across devices. Go back and copy the shared text if you need it. Switching copies clears Undo.":@"Your text stays in the previous copy in Recovery Center. Switching copies clears Undo.";
    if(self.laterEdits){
        NSString *effect=mine?[NSString stringWithFormat:@"“%@” will replace “%@” across devices. Go back to copy the shared text if you need it.",QuickAddPreview(LabCaption(self.captionBook,conflict[@"mine"]),54),QuickAddPreview(LabCaption(self.captionBook,conflict[@"server"]),54)]:deleted?@"The bullet will stay deleted in the shared outline.":@"The shared text won’t change. Go back to copy your earlier edit if you need it.";
        message=[effect stringByAppendingString:@" Your newer edits stay on this device and won’t be sent."];
    }
    if([self matchingPreviews]){
        message=mine?@"The full texts differ. Go back to compare or copy the shared text before replacing it across devices.":@"The full texts differ. Go back to compare or copy your edit before keeping the shared version.";
        message=[message stringByAppendingString:self.laterEdits?@" Newer edits stay on this device.":@" Switching copies clears Undo."];
    }
    if(deleted && [self privateWording])message=@"Your newer draft stays on this device. Your earlier edit may be lost. Go back and copy it first if you need it.";
    UIAlertController *confirm=[UIAlertController alertControllerWithTitle:mine?@"Replace the shared text?":deleted?@"Keep this bullet deleted?":@"Keep the shared text?" message:message preferredStyle:UIAlertControllerStyleAlert];
    [confirm addAction:[UIAlertAction actionWithTitle:@"Go back" style:UIAlertActionStyleCancel handler:nil]];
    [confirm addAction:[UIAlertAction actionWithTitle:mine?@"Replace shared text":deleted?@"Keep deleted":@"Keep shared text" style:mine || (deleted && [self privateWording])?UIAlertActionStyleDestructive:UIAlertActionStyleDefault handler:^(UIAlertAction *action){[self sendChoice:mine?@"keep-mine":@"use-server"];}]];
    [self presentViewController:confirm animated:YES completion:nil];
}
- (void)sendChoice:(NSString *)choice {
    if(sending)return;
    NSMutableDictionary *payload=reopen?[@{@"client":@"ios",@"action":@"open"} mutableCopy]:self.input.mutableCopy;
    if(conflict){
        payload[@"action"]=@"resolve";payload[@"review"]=conflict[@"review"];
        payload[@"choice"]=choice;
    }
    NSURLRequest *request=LabRequest(payload);
    NSDictionary *pending=self.checkingChoice;
    if(choice){
        BOOL mine=[choice isEqual:@"keep-mine"];
        pending=@{@"note":conflict[@"note"],@"mine":@(mine),@"server":conflict[@"server"],@"expected":conflict[mine?@"mine":@"server"]};
    }
    if(payload[@"base"] && !self.persistRequest(self.input,pending)){
        if(choice){notice=@"Couldn’t save your choice. Nothing was sent. Check storage and try again.";[self render];UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,notice);return;}
        error=self.retrying?@"Couldn’t start the retry. Check storage and try again.":@"Couldn’t save the request on this device. Nothing was sent. Check storage and try again.";[self render];return;
    }
    self.checkingChoice=pending;
    sending=YES;[self render];
    NSURLSession *session=[NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration delegate:self delegateQueue:NSOperationQueue.mainQueue];
    [[session dataTaskWithRequest:request completionHandler:^(NSData *data,NSURLResponse *response,NSError *failure){
        self->sending=NO; NSDictionary *previous=self->conflict;self->notice=nil;
        self->rechecked=pending && !choice;
        NSDictionary *nextConflict=nil;
        id reply=data.length && data.length<=67108864?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
        if(![reply isKindOfClass:NSDictionary.class])reply=nil;
        self->error=payload[@"base"]?nil:@"Couldn’t open the shared test outline. Check the local server and try again.";
        if(payload[@"base"])self.retrying=YES;
        if([reply[@"state"] isEqual:@"error"] && [reply[@"message"] isKindOfClass:NSString.class]){
            self->error=reply[@"message"];
            if(payload[@"base"] && [reply[@"code"] isEqual:@"reopen"]){
                // Never suggest resending an expired request. Only the
                // changed-outline refusal establishes that another edit exists.
                self->reopen=YES;
                self->error=[self->error hasPrefix:@"The shared outline changed."]?@"The shared outline changed.":nil;
                self.expired();
            }
        }else if(payload[@"base"] && [reply[@"state"] isEqual:@"conflict"] && LabRow(self.input[@"nodes"],reply[@"note"]) && [reply[@"review"] isKindOfClass:NSString.class] && [reply[@"mine"] isKindOfClass:NSString.class] && (reply[@"server"]==NSNull.null||[reply[@"server"] isKindOfClass:NSString.class]) && [reply[@"canKeep"] isKindOfClass:NSNumber.class]){
            nextConflict=reply;
            if(self.checkingChoice && self.persistRequest(self.input,nil))self.checkingChoice=nil;
            if(previous)self->notice=[previous[@"note"] isEqual:reply[@"note"]]?@"The shared text changed again. Review it before choosing.":@"Another bullet needs review.";
        }else if([reply[@"state"] isEqual:@"ready"] && [reply[@"nodes"] isKindOfClass:NSArray.class] && [reply[@"base"] isKindOfClass:NSString.class] && [reply[@"base"] length]){
            if(self.install([NSJSONSerialization dataWithJSONObject:reply[@"nodes"] options:0 error:nil],reply[@"base"],self->reopen))return;
            self->error=payload[@"base"]?@"Couldn’t save the shared version. Some edits may have reached the server. Check storage and retry.":@"Couldn’t save the new copy. Check storage and try again.";
        }
        self->conflict=nextConflict;
        [self render];
        UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,nil);
    }] resume];
    [session finishTasksAndInvalidate];
}
@end
#endif
