// Included in Editor. The app owns the picker and sharing; Blood owns the
// parser, limits, projection and the single undoable append.
- (void)transferError:(NSString *)message {
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:@"Couldn’t transfer outline" message:message preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
    [self presentViewController:alert animated:YES completion:nil];
}
- (void)previewOPML:(NSData *)data named:(NSString *)source {
    if(labCopy || scribble || emptyDay || outlineQuery || local.locked || local.unsaved || field.markedTextRange || [self pendingDayText]){
        [self transferError:@"Open an editable page and finish saving before importing."];return;
    }
    if(!data.length){[self transferError:@"Choose a nonempty OPML file or paste OPML text."];return;}
    NSString *branch=QuickAddPreview(source,80);
    if(!branch.length)branch=[@"OPML · " stringByAppendingString:[NSDateFormatter localizedStringFromDate:NSDate.date dateStyle:NSDateFormatterMediumStyle timeStyle:NSDateFormatterShortStyle]];
    NSData *label=[branch dataUsingEncoding:NSUTF8StringEncoding];
    uint32_t dest=rootKey,info[11]={0};
    if(!blood_ios_import_named(bookHandle,dest,data.bytes,data.length,label.bytes,label.length,false,info,11)){
        NSArray *errors=@[@"Cannot read this data.",@"Destination unavailable.",@"Malformed XML.",@"This OPML format isn’t supported yet.",@"No bullets found.",@"Too much data or nesting.",@"The outline is full.",@"Rename the file and try again.",@"A mirror creates a loop or has no independent source."];
        NSString *why=info[2]<errors.count?errors[info[2]]:errors[0];
        if(info[2]==2||info[2]==3){
            const uint8_t *bytes=data.bytes;uint32_t line=1;
            for(NSUInteger i=0;i<MIN(data.length,info[3]);i++)if(bytes[i]=='\n'||(bytes[i]=='\r'&&(i+1==data.length||bytes[i+1]!='\n')))line++;
            why=[why stringByAppendingFormat:@" Check line %u.",line];
        }
        [self transferError:[why stringByAppendingString:@" Nothing was added."]];return;
    }
    NSString *name=dest?QuickAddPreview([self titleForKey:dest],48):@"Home";
    LocalBook *book=local;
    sqlite3_int64 revision=book.revision;
    uint32_t total=info[0]+1;
    NSString *title=[NSString stringWithFormat:@"Import %u %@?",info[0],info[0]==1?@"bullet":@"bullets"];
    NSString *detail=[NSString stringWithFormat:@"Add “%@” under %@. Undo removes the entire import.",branch,name.length?name:@"Untitled"];
    if(info[10])detail=[detail stringByAppendingFormat:@"\n\n%u %@ will stay linked. Edits appear wherever the bullet is mirrored.",info[10],info[10]==1?@"mirror":@"mirrors"];
    if(info[9])detail=[detail stringByAppendingString:@"\n\nLinks in this import can connect to notes or files already in your outline."];
    NSArray *one=@[@"field split into bullets",@"blank line skipped",@"field with unsupported formatting",@"metadata field skipped",@"mirror copied as a regular bullet"];
    NSArray *many=@[@"fields split into bullets",@"blank lines skipped",@"fields with unsupported formatting",@"metadata fields skipped",@"mirrors copied as regular bullets"];
    if(info[1])detail=[detail stringByAppendingString:@"\n"];
    for(NSNumber *slot in @[@4,@0,@2,@1,@3]){
        int i=slot.intValue;uint32_t count=info[4+i];
        if(count)detail=[detail stringByAppendingFormat:@"\n%u %@",count,count==1?one[i]:many[i]];
    }
    UIAlertController *preview=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
    [preview addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [preview addAction:[UIAlertAction actionWithTitle:@"Import" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        if(self->local!=book || book.revision!=revision || self->rootKey!=dest || self->emptyDay || self->scribble || self->outlineQuery || book.unsaved){
            [self transferError:@"The page changed. Nothing was added."];return;
        }
        NSMutableData *ids=[NSMutableData data];
        if(self->snapshotMode)for(uint32_t i=0;i<total;i++)[ids appendData:[NSUUID.UUID.UUIDString.lowercaseString dataUsingEncoding:NSASCIIStringEncoding]];
        uint64_t stamp=(uint64_t)(NSDate.date.timeIntervalSince1970*1000);
        uint32_t key=[self commitAppend:^uint32_t(uint64_t handle){
            uint32_t report[9];
            if(ids.length)return blood_ios_import_saved(handle,dest,data.bytes,data.length,label.bytes,label.length,ids.bytes,ids.length,stamp,report,9);
            return blood_ios_import_named(handle,dest,data.bytes,data.length,label.bytes,label.length,true,report,9);
        }];
        if(!key){[self transferError:@"Nothing was added. Check available space and try again."];return;}
        [self clearReceipt];[self indexRows];[self openBranch:key query:nil here:NO];
    }]];
    [self presentViewController:preview animated:YES completion:nil];
}
- (void)reviewTrash {
    if(!snapshotMode || labCopy || field.markedTextRange || local.locked || self.presentedViewController)return;
    [self storeRow];if(local.unsaved)return;
    [field resignFirstResponder];[self clearReceipt];
    uint32_t dummy=0,count=blood_ios_trash_roots(bookHandle,&dummy,0);
    NSMutableData *keys=[NSMutableData dataWithLength:count*4];
    if(count && blood_ios_trash_roots(bookHandle,keys.mutableBytes,count)!=count)return;
    TrashList *list=[[TrashList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.keys=keys;
    __weak Editor *owner=self;
    sqlite3_int64 revision=local.revision;uint64_t book=bookHandle;
    list.preview=^uint32_t(NSData *branches){
        Editor *e=owner;if(!e || e->bookHandle!=book || e->local.revision!=revision)return 0;
        return blood_ios_restore_group(book,branches.bytes,branches.length/4,false);
    };
    list.needed=^uint32_t(NSData *branches,uint32_t *extra){
        Editor *e=owner;if(!e || e->bookHandle!=book || e->local.revision!=revision)return 0;
        return blood_ios_restore_needed(book,branches.bytes,branches.length/4,extra,29);
    };
    list.describe=^NSDictionary *(uint32_t key){
        Editor *e=owner;if(!e || e->bookHandle!=book || e->local.revision!=revision)return nil;
        uint32_t info[5];uint16_t buf[16384];
        uint32_t n=blood_ios_trash_info(book,key,buf,16384,info,5);
        if(!n || info[0]>16384)return nil;
        NSString *name=e->scribble?@"Hidden note":[[NSString alloc] initWithCharacters:buf length:info[0]];
        NSString *parent=[e titleForKey:info[2]];
        NSString *label=parent.length?QuickAddPreview(parent,40):@"Untitled";
        NSString *where=!(info[1]&1)?@"Original location unknown":@"Original location unavailable";
        uint32_t required=info[1]&32?info[3]:info[1]&64?info[4]:0;
        NSString *neighborTitle=@"";
        if(info[1]&2)where=[@"In " stringByAppendingString:label];
        else if(info[1]&8)where=[NSString stringWithFormat:@"Can add at the end of %@",label];
        else if(!parent && info[2]){
            uint32_t prev[5];
            if(blood_ios_trash_info(book,info[2],buf,16384,prev,5) && prev[0]<=16384){
                NSString *deleted=e->scribble?@"Parent":[[NSString alloc] initWithCharacters:buf length:prev[0]];
                required=info[2];neighborTitle=label=deleted.length?QuickAddPreview(deleted,22):@"Parent";
                where=[NSString stringWithFormat:@"%@ is also in Trash",label];
            }
        }
        NSString *detail=[NSString stringWithFormat:@"%u %@ · %@",n,n==1?@"bullet":@"bullets",where];
        if(info[1]&16)detail=[@"Mirror · " stringByAppendingString:where];
        NSString *size=info[1]&16?@"Mirror":[NSString stringWithFormat:@"%u %@",n,n==1?@"bullet":@"bullets"];
        if(required && required!=info[2]){
            uint32_t other[5];
            if(blood_ios_trash_info(book,required,buf,16384,other,5) && other[0]<=16384){
                NSString *neighbor=e->scribble?@"Hidden note":[[NSString alloc] initWithCharacters:buf length:other[0]];
                neighborTitle=neighbor.length?QuickAddPreview(neighbor,22):@"Untitled";
                detail=[NSString stringWithFormat:info[1]&128?@"%@ · Select “%@” and its missing neighbors, too.":@"%@ · Restore “%@” first or select both to keep the order.",size,neighborTitle];
            }
        }
        return @{@"name":name.length?QuickAddPreview(name,80):@"Untitled",@"short":name.length?QuickAddPreview(name,22):@"Untitled",@"detail":detail,@"size":size,@"count":@(n),@"flags":@(info[1]),@"parent":label};
    };
    list.recover=^(uint32_t key,RestorePlace place,NSData *branches){
        Editor *e=owner;if(!e)return;
        [e dismissViewControllerAnimated:YES completion:^{
            if(!e.view.window || e->bookHandle!=book || e->local.revision!=revision || e->local.unsaved || e->field.markedTextRange || ![e->field.text isEqual:e->storedText]){
                [e showReceipt:@"Outline changed. Reopen Trash." key:nil];return;
            }
            if(!key){[e copyTrash];return;}
            if(![e commitAppend:^uint32_t(uint64_t h){
                if(branches)return blood_ios_restore_group(h,branches.bytes,branches.length/4,true);
                return place==RestoreParent?blood_ios_restore_under_parent(h,key,true):blood_ios_restore_branch(h,key,place==RestoreHome,true);
            }]){
                [e showReceipt:@"Couldn’t restore. Still in Trash." key:nil];return;
            }
            [e readBookmarks];[e loadRow:e->activeRow selection:e->field.selectedRange];
            uint32_t restored[4];
            NSString *parent=blood_ios_scope(book,key,restored,4)?[e titleForKey:restored[3]]:nil;
            NSString *placeName=parent.length?QuickAddPreview(parent,24):@"Untitled";
            NSString *name=[e titleForKey:key];
            NSString *message=branches?[NSString stringWithFormat:@"Restored %lu branches in place",(unsigned long)branches.length/4]:[NSString stringWithFormat:@"Restored %@ in %@",name.length?QuickAddPreview(name,24):@"Untitled",placeName];
            [e showReceipt:message key:@(key) action:Restored];
            for(UIView *line in e->lines)if(line.tag==key && [line.subviews.firstObject isKindOfClass:NodeText.class] && CGRectIntersectsRect(line.frame,e->paper.bounds)){
                [e highlightFrame:line.frame];break;
            }
        }];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    nav.sheetPresentationController.detents=@[UISheetPresentationControllerDetent.mediumDetent,UISheetPresentationControllerDetent.largeDetent];
    if(UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory))nav.sheetPresentationController.selectedDetentIdentifier=UISheetPresentationControllerDetentIdentifierLarge;
    nav.sheetPresentationController.prefersGrabberVisible=YES;
    [self presentViewController:nav animated:YES completion:nil];
}
- (void)copyTrash {
    uint8_t dummy=0;
    uint32_t n=blood_ios_trash_json(bookHandle,&dummy,0);
    NSMutableData *data=[NSMutableData dataWithLength:n];
    if(!n || blood_ios_trash_json(bookHandle,data.mutableBytes,n)!=n){[self transferError:@"Couldn’t read Trash."];return;}
    [self previewBackup:data named:@"Trash.json" fromTrash:YES];
}
- (NSArray *)fileKeys:(uint64_t)handle labels:(NSMutableDictionary *)labels {
    uint8_t dummy=0;
    uint32_t n=blood_ios_file_keys(handle,&dummy,0);
    if(!n)return @[];
    if(n==UINT32_MAX)return nil;
    NSMutableData *buffer=[NSMutableData dataWithLength:n];
    if(blood_ios_file_keys(handle,buffer.mutableBytes,n)!=n)return nil;
    NSString *text=[[NSString alloc] initWithData:buffer encoding:NSUTF8StringEncoding];
    if(![text hasSuffix:@"\n"])return nil;
    NSMutableArray *keys=[NSMutableArray array];
    for(NSString *line in [[text substringToIndex:text.length-1] componentsSeparatedByString:@"\n"]){
        NSRange tab=[line rangeOfString:@"\t"];
        if(tab.location==NSNotFound || !tab.location)return nil;
        NSString *key=[line substringToIndex:tab.location];
        [keys addObject:key];
        NSString *label=QuickAddPreview([line substringFromIndex:NSMaxRange(tab)],40);
        labels[key]=label.length?label:[NSString stringWithFormat:@"Unnamed image (%@)",key.pathExtension];
    }
    return keys;
}
- (NSString *)fileSummary:(NSDictionary *)files labels:(NSDictionary *)labels bytes:(NSUInteger)bytes {
    NSUInteger count=files.count,total=labels.count;
    NSString *size=[NSByteCountFormatter stringFromByteCount:bytes countStyle:NSByteCountFormatterCountStyleFile];
    NSString *summary=[NSString stringWithFormat:@"%lu %@ · %@",(unsigned long)count,count==1?@"file":@"files",size];
    if(count<total){
        NSMutableArray *names=[NSMutableArray array];
        if(!scribble)for(NSString *key in [labels.allKeys sortedArrayUsingSelector:@selector(compare:)]){
            if(!files[key])[names addObject:labels[key]];
            if(names.count==3)break;
        }
        NSString *list=names.count?[NSString stringWithFormat:@": %@%@",[names componentsJoinedByString:@", "],total-count>names.count?@"…":@""]:@"";
        summary=[summary stringByAppendingFormat:@"\n%lu missing%@. Only references remain.",(unsigned long)(total-count),list];
    }
    return summary;
}
- (void)previewBackup:(NSData *)data named:(NSString *)name fromTrash:(BOOL)trash {
    BOOL json=[name.pathExtension.lowercaseString isEqual:@"json"];
    BOOL packed=[name.pathExtension.lowercaseString isEqual:@"dfpack"];
    NSMutableDictionary *files=nil;
    NSUInteger totalSize=data.length;
    if(packed){
        // Blood checks every length, name, reference, checksum and the exact
        // end before the host touches a range. Names never become file paths.
        if(!data.length || !blood_ios_check_pack(data.bytes,data.length))data=nil;
        else {
            files=[NSMutableDictionary dictionary];
            const uint8_t *p=data.bytes;
            NSUInteger n=OSReadLittleInt32(p,8),at=16+n;
            while(at<data.length){
                NSUInteger keyLength=OSReadLittleInt32(p,at);at+=4;
                NSString *key=[[NSString alloc] initWithBytes:p+at length:keyLength encoding:NSASCIIStringEncoding];at+=keyLength;
                NSUInteger size=OSReadLittleInt32(p,at);at+=4;
                files[key]=[data subdataWithRange:NSMakeRange(at,size)];at+=size;
            }
            data=[data subdataWithRange:NSMakeRange(16,n)];
        }
    }
    uint64_t h=!data.length?0:json?blood_ios_from_json(data.bytes,data.length):blood_ios_restore(data.bytes,data.length);
    if(!h){
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:@"Couldn’t open backup" message:[NSString stringWithFormat:@"“%@” is damaged or unsupported. Your outline hasn’t changed.",name] preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        [alert addAction:[UIAlertAction actionWithTitle:@"Choose another file" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){[self chooseFile:YES];}]];
        [self presentViewController:alert animated:YES completion:nil];return;
    }
    uint32_t dummy=0,n=blood_ios_index(h,&dummy,0);
    BOOL limited=blood_ios_row_policy(h,0)!=0;
    NSData *snapshot=json?BookBytes(h):data;
    NSMutableDictionary *labels=[NSMutableDictionary dictionary];
    NSArray *keys=packed?[self fileKeys:h labels:labels]:nil;
    uint32_t deleted=limited?blood_ios_trash_count(h):0;
    blood_ios_drop_book(h);
    if(packed && (!keys || keys.count<files.count)){[self transferError:@"Couldn’t verify the attached files. Your outline hasn’t changed."];return;}
    NSString *detail=[NSString stringWithFormat:@"%@ · %u %@\n\n%@Your original stays in Recovery Center. Attached files aren’t included. Switching clears Undo.",QuickAddPreview(name,80),n,n==1?@"bullet":@"bullets",limited?@"Changes stay on this device. ":@""];
    if(packed)detail=[NSString stringWithFormat:@"%@ · %u %@\n%@\n\nOnly open files from people you trust. Your original stays in Recovery Center. Switching clears Undo.",QuickAddPreview(name,60),n,n==1?@"bullet":@"bullets",[self fileSummary:files labels:labels bytes:totalSize]];
    if(deleted)detail=[detail stringByAppendingFormat:@"\n%u in Trash.",deleted];
    for(NSString *file in [NSUserDefaults.standardUserDefaults arrayForKey:[originalFile stringByAppendingString:@".labReviews"]]){
        if([NSUserDefaults.standardUserDefaults boolForKey:[file stringByAppendingString:@".unsent"]]){
            detail=[detail stringByAppendingString:@"\nUnsent edits stay in the previous copy."];break;
        }
    }
    if(trash)detail=[NSString stringWithFormat:@"%u deleted %@ will open in a separate outline. Removed mirrors become plain placeholders. Restore in Trash to keep their links. Your outline stays unchanged. Switching clears Undo.",n,n==1?@"bullet":@"bullets"];
    UIAlertController *ask=[UIAlertController alertControllerWithTitle:trash?@"Open Trash as a copy?":@"Open backup as a copy?" message:detail preferredStyle:UIAlertControllerStyleAlert];
    [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    [ask addAction:[UIAlertAction actionWithTitle:@"Open copy" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
        if(self->local.unsaved || self->field.markedTextRange){[self transferError:@"Save your current changes before switching outlines."];return;}
        NSString *file=SaveSeparateCopy(self->originalFile,snapshot,files);
        if(!file){[self transferError:@"Couldn’t verify a saved copy. Your current outline hasn’t changed."];return;}
        [NSUserDefaults.standardUserDefaults setObject:trash?@"Recovered bullets":name forKey:[file stringByAppendingString:@".title"]];
        [self switchToFile:file];
    }]];
    [self presentViewController:ask animated:YES completion:nil];
}
- (void)chooseAttachmentReplacing:(NSRange)range {
    [field resignFirstResponder];[self storeRow];
    if(!local || local.locked || local.unsaved || labCopy || field.markedTextRange || !field.editable)return;
    if(NSMaxRange(range)>storedText.length || ![field.text isEqual:storedText])return;
    NSMutableOrderedSet *types=[NSMutableOrderedSet orderedSet];
    NSString *pictures=@"jpg jpeg png webp gif";
    NSString *files=@"pdf doc docx odt rtf pages xls xlsx ods numbers csv tsv ppt pptx odp key txt md epub zip 7z rar tar gz tgz bz2 xz mp3 m4a aac ogg wav flac opus mp4 m4v mov webm avi mkv gpx heic heif json yaml yml xml opml ics vcf";
    NSString *extensions=range.length?([storedText characterAtIndex:range.location]=='!'?pictures:files):[NSString stringWithFormat:@"%@ %@",pictures,files];
    for(NSString *ext in [extensions componentsSeparatedByString:@" "]){
        UTType *type=[UTType typeWithFilenameExtension:ext];if(type)[types addObject:type];
    }
    UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types.array asCopy:YES];
    attachmentPicker=picker;attachmentRow=activeRow;attachmentRevision=local.revision;
    attachmentRange=range.length?range:NSMakeRange(storedText.length,0);
    picker.delegate=self;[self presentViewController:picker animated:YES completion:nil];
}
- (void)attachDocument:(NSURL *)url {
    void (^failure)(NSString *,BOOL)=^(NSString *why,BOOL retry){
        NSString *title=[NSString stringWithFormat:@"Couldn’t attach %@",QuickAddPreview(url.lastPathComponent,60)];
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:title message:why preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        if(self->activeRow==self->attachmentRow && self->attachmentRevision==self->local.revision && [self->field.text isEqual:self->storedText])
            [alert addAction:[UIAlertAction actionWithTitle:@"Choose another file" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[self chooseAttachmentReplacing:self->attachmentRange];}]];
        if(retry)[alert addAction:[UIAlertAction actionWithTitle:@"Try again" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){[self attachDocument:url];}]];
        [self presentViewController:alert animated:YES completion:nil];
    };
    if(!local || labCopy || local.locked || local.unsaved || field.markedTextRange || !field.editable ||
       activeRow!=attachmentRow || attachmentRevision!=local.revision || ![field.text isEqual:storedText]){
        failure(@"The note changed. Check the note before attaching a file.",NO);return;
    }
    NSNumber *size=nil,*regular=nil;
    if(![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || !regular.boolValue ||
       ![url getResourceValue:&size forKey:NSURLFileSizeKey error:nil] || !size.unsignedLongLongValue || size.unsignedLongLongValue>10000000){
        failure(@"Choose a nonempty file up to 10 MB.",NO);return;
    }
    NSData *data=[NSData dataWithContentsOfURL:url];
    if(data.length!=size.unsignedIntegerValue){failure(@"Couldn’t read this file.",YES);return;}
    NSString *ext=url.pathExtension.lowercaseString;
    if([ext isEqual:@"jpeg"])ext=@"jpg";
    BOOL picture=[@[@"jpg",@"png",@"gif",@"webp"] containsObject:ext];
    CGSize natural=CGSizeZero;
    if(picture && !ImagePreview(data,ext,&natural)){
        failure(@"Choose a valid PNG, JPEG, GIF or WebP up to 40 megapixels.",NO);return;
    }
    NSString *key=[NSUUID.UUID.UUIDString.lowercaseString stringByAppendingPathExtension:ext];
    NSData *label=[url.lastPathComponent dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSData *identifier=[key dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    uint16_t token[512];
    uint32_t count=picture?blood_ios_image(identifier.bytes,identifier.length/2,natural.width,natural.height,token,512):blood_ios_file(label.bytes,label.length/2,identifier.bytes,identifier.length/2,size.unsignedIntValue,token,512);
    if(!count){failure(@"Unsupported file type. Try a PDF or text file.",NO);return;}
    uint32_t plan[3];uint16_t check[768];
    if(attachmentRange.length){
        NSData *old=[storedText dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        uint32_t request=[storedText characterAtIndex:attachmentRange.location]=='!'?14:15;
        if(blood_ios_intent(old.bytes,storedText.length,attachmentRange.location,NSMaxRange(attachmentRange),request,token,count,check,768,plan,3,disabledPlugins)!=request){
            failure(request==14?@"Choose a replacement PNG, JPEG, GIF or WebP image.":@"Choose a replacement document, such as a PDF or text file.",NO);return;
        }
        count=plan[2];
    }
    NSString *replacement=[[NSString alloc] initWithCharacters:attachmentRange.length?check:token length:count];
    NSString *value=[storedText stringByReplacingCharactersInRange:attachmentRange withString:replacement];
    if(value.length>16384){failure(@"Not enough room in this note.",NO);return;}
    NSData *text=[value dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    NSUInteger end=attachmentRange.location+count;
    if(blood_ios_intent(text.bytes,value.length,attachmentRange.location,end,0,text.bytes,0,check,768,plan,3,disabledPlugins)!=3 || plan[2]!=count || ![replacement isEqual:[[NSString alloc] initWithCharacters:check length:count]]){
        failure(@"The formatting here would hide this attachment. Finish the Markdown first.",NO);return;
    }
    NSRange range=field.selectedRange;
    NSRange after=attachmentRange.length?NSMakeRange(end,0):range;
    uint32_t target=snapshotMode?(blood_ios_mirror_source(bookHandle,activeRow)?:activeRow):activeRow;
    local.pendingFiles=@{key:data};
    uint32_t saved=[self commitAppend:^uint32_t(uint64_t h){
        uint32_t positions[4]={range.location,NSMaxRange(range),after.location,NSMaxRange(after)};
        return blood_ios_edit(h,target,0,text.bytes,text.length/2,positions,4);
    }];
    local.pendingFiles=nil;
    if(!saved){failure(@"Nothing was added. Check available storage. This copy can hold up to 250 MB of files.",YES);return;}
    [self indexRows];[self loadRow:activeRow selection:after];[self showActiveRow];
    [self showReceipt:attachmentRange.length?(picture?@"Image replaced":@"File replaced"):picture?@"Image attached locally":@"File attached locally" key:nil action:Attached];
}
- (void)documentPicker:(UIDocumentPickerViewController *)picker didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    NSURL *url=urls.firstObject;
    if(!url.isFileURL)return;
    // Both pickers request copies. Never delete a provider's original. Keep
    // attachment copies available for Try again until the next cold launch.
    if(picker==attachmentPicker){[self attachDocument:url];return;}
    [self readImport:url];
    if([url.URLByDeletingLastPathComponent.URLByResolvingSymlinksInPath.path isEqual:PickerInbox().URLByResolvingSymlinksInPath.path])
        [NSFileManager.defaultManager removeItemAtURL:url error:nil];
}
- (void)readImport:(NSURL *)url {
    NSNumber *size=nil;
    BOOL backup=[@[@"dfo",@"dfpack",@"json"] containsObject:url.pathExtension.lowercaseString];
    if(![url getResourceValue:&size forKey:NSURLFileSizeKey error:nil]||size.unsignedLongLongValue>(backup?64:20)*1024*1024){
        [self transferError:backup?@"Choose a readable backup up to 64 MB.":@"Choose a readable OPML file up to 20 MB."];return;
    }
    NSData *data=[NSData dataWithContentsOfURL:url];
    if(data.length!=size.unsignedIntegerValue){[self transferError:@"Couldn’t read the complete file. Try again."];return;}
    if(backup)[self previewBackup:data named:url.lastPathComponent fromTrash:NO];
    else [self previewOPML:data named:url.lastPathComponent.stringByDeletingPathExtension];
}
- (void)copyMarkdown {
    if(anchorKey)return;
    [self copyMarkdownFor:nil];
}
- (void)resetSelectionCopy {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(resetSelectionCopy) object:nil];
    UIButtonConfiguration *config=copySelection.configuration;
    config.title=@"Copy";copySelection.configuration=config;
}
- (void)copySelectedMarkdown {
    if(!selectedBranches || ![self canSelectBranches] || self.presentedViewController)return;
    [self copyMarkdownFor:selectedBranches];
}
- (void)copyMarkdownFor:(NSData *)keys {
    if(!bookHandle || labCopy || scribble || emptyDay || field.markedTextRange || [self pendingDayText])return;
    if(!keys)[self storeRow];
    uint32_t (^write)(uint8_t *,uint32_t)=^uint32_t(uint8_t *out,uint32_t size){
        return keys?blood_ios_selected_markdown(bookHandle,keys.bytes,keys.length/4,out,size):blood_ios_markdown(bookHandle,rootKey,out,size);
    };
    uint8_t dummy=0;
    uint32_t n=write(&dummy,0);
    if(!n || n>8*1024*1024){
        [self transferError:@"Nothing was copied. Check that the page has text or try a smaller branch."];return;
    }
    NSMutableData *data=[NSMutableData dataWithLength:n];
    NSString *text=write(data.mutableBytes,n)==n?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
    if(!text.length){[self transferError:@"Couldn’t prepare the complete Markdown. Nothing was copied."];return;}
    UIPasteboard *pasteboard=UIPasteboard.generalPasteboard;
    pasteboard.string=text;
    if(![pasteboard.string isEqual:text]){[self transferError:@"Couldn’t copy the Markdown to the clipboard."];return;}
    cutToken=nil;blood_ios_forget_cut(bookHandle);
    [[UINotificationFeedbackGenerator new] notificationOccurred:UINotificationFeedbackTypeSuccess];
    if(keys && !selectedBranches){
        [self showReceipt:@"Branch copied as Markdown" key:nil action:CopiedMarkdown];
        return;
    }
    if(keys){
        [self resetSelectionCopy];
        UIButtonConfiguration *config=copySelection.configuration;
        config.title=@"✓ Copied";copySelection.configuration=config;
        [self performSelector:@selector(resetSelectionCopy) withObject:nil afterDelay:2];
        UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,@"Selection copied as Markdown");
        return;
    }
    [self showReceipt:rootKey?@"Page copied as Markdown":@"Outline copied as Markdown" key:nil action:CopiedMarkdown];
}
- (void)shareOPML {
    uint8_t dummy=0;
    uint32_t n=blood_ios_opml(bookHandle,rootKey,&dummy,0);
    if(!n||n>67108864){[self transferError:@"This page can’t be exported as OPML. Try a smaller branch or check for invalid XML characters."];return;}
    NSMutableData *bytes=[NSMutableData dataWithLength:n];
    NSString *scopeName=rootKey&&!scribble?QuickAddPreview([self titleForKey:rootKey],50):@"";
    NSCharacterSet *invalid=[NSCharacterSet characterSetWithCharactersInString:@"/\\:*?\"<>|\n\r\t"];
    NSString *suffix=scopeName.length?[@" - " stringByAppendingString:[[scopeName componentsSeparatedByCharactersInSet:invalid] componentsJoinedByString:@"-"]]:@"";
    if(blood_ios_opml(bookHandle,rootKey,bytes.mutableBytes,n)!=n){[self transferError:@"Couldn’t export this page."];return;}
    [self shareBytes:bytes named:[NSString stringWithFormat:@"Dotflowy%@.opml",suffix]];
}
- (NSURL *)prepareBytes:(NSData *)bytes named:(NSString *)name {
    NSURL *folder=[TransferScratch() URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    NSURL *file=[folder URLByAppendingPathComponent:name];
    if(!bytes.length || ![name isEqual:name.lastPathComponent] || [name isEqual:@"."] || [name isEqual:@".."] || ![NSFileManager.defaultManager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:nil]||
       ![bytes writeToURL:file options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:nil]){
        [NSFileManager.defaultManager removeItemAtURL:folder error:nil];
        [self transferError:@"Couldn’t prepare the file. Check available space and try again."];return nil;
    }
    return file;
}
- (NSInteger)numberOfPreviewItemsInPreviewController:(QLPreviewController *)controller {return previewFile?1:0;}
- (id<QLPreviewItem>)previewController:(QLPreviewController *)controller previewItemAtIndex:(NSInteger)index {return previewFile;}
- (void)clearPreview {
    if(previewFile)[NSFileManager.defaultManager removeItemAtURL:previewFile.URLByDeletingLastPathComponent error:nil];
    previewFile=nil;
}
- (void)previewControllerDidDismiss:(QLPreviewController *)controller { [self clearPreview]; }
- (void)openBytes:(NSData *)bytes named:(NSString *)name {
    previewFile=[self prepareBytes:bytes named:name];if(!previewFile)return;
    if(![QLPreviewController canPreviewItem:previewFile]){
        [self clearPreview];[self shareBytes:bytes named:name];return;
    }
    QLPreviewController *preview=[QLPreviewController new];preview.dataSource=self;preview.delegate=self;
    [self presentViewController:preview animated:YES completion:nil];
}
- (void)shareBytes:(NSData *)bytes named:(NSString *)name {
    NSURL *file=[self prepareBytes:bytes named:name];if(!file)return;
    NSURL *folder=file.URLByDeletingLastPathComponent;
    UIActivityViewController *share=[[UIActivityViewController alloc] initWithActivityItems:@[file] applicationActivities:nil];
    share.popoverPresentationController.sourceView=moreButton;
    share.completionWithItemsHandler=^(UIActivityType type,BOOL success,NSArray *items,NSError *error){
        [NSFileManager.defaultManager removeItemAtURL:folder error:nil];
        if(error)[self transferError:@"The file wasn’t shared. Try again."];
    };
    [self presentViewController:share animated:YES completion:nil];
}
- (void)chooseFile:(BOOL)backup {
    NSArray *types=backup?@[[UTType typeWithFilenameExtension:@"dfo"]?:UTTypeData,[UTType typeWithFilenameExtension:@"dfpack"]?:UTTypeData,UTTypeJSON]:@[[UTType typeWithFilenameExtension:@"opml"]?:UTTypeData,UTTypeXML,UTTypePlainText];
    UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:YES];
    picker.delegate=self;[self presentViewController:picker animated:YES completion:nil];
}
- (UIMenu *)transferMenu {
    __weak Editor *owner=self;
    UIAction *file=[UIAction actionWithTitle:@"Import OPML…" image:[UIImage systemImageNamed:@"folder"] identifier:nil handler:^(UIAction *a){[owner chooseFile:NO];}];
    UIAction *restore=[UIAction actionWithTitle:@"Open backup as a copy…" image:[UIImage systemImageNamed:@"doc.on.doc"] identifier:nil handler:^(UIAction *a){[owner chooseFile:YES];}];
    UIAction *paste=[UIAction actionWithTitle:@"Paste OPML…" image:[UIImage systemImageNamed:@"doc.on.clipboard"] identifier:nil handler:^(UIAction *a){
        [owner previewOPML:[UIPasteboard.generalPasteboard.string dataUsingEncoding:NSUTF8StringEncoding] named:@""];
    }];
    UIAction *share=[UIAction actionWithTitle:@"Export OPML…" image:[UIImage systemImageNamed:@"square.and.arrow.up"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(!e || e->emptyDay || e->labCopy || e->scribble || e->field.markedTextRange || [e pendingDayText])return;
        uint32_t root=e->rootKey;
        LocalBook *book=e->local;
        sqlite3_int64 revision=book.revision;
        NSString *title=root?[NSString stringWithFormat:@"Export “%@” and its contents?",QuickAddPreview([e titleForKey:root],42)]:@"Export your entire outline?";
        NSString *links=e->snapshotMode?@"Note links become text. Links outside this page lose their titles.":@"Local note links become text.";
        NSString *detail=[NSString stringWithFormat:@"Includes folded, completed and locked bullets, mirrors and spoilers. %@ Attached files, Daily links and history aren’t included.",links];
        UIAlertController *ask=[UIAlertController alertControllerWithTitle:title message:detail preferredStyle:UIAlertControllerStyleAlert];
        [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        [ask addAction:[UIAlertAction actionWithTitle:@"Share OPML" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
            if(e->local!=book || book.revision!=revision || e->rootKey!=root || e->emptyDay || e->scribble){[e transferError:@"The page changed. Open Export OPML again."];return;}
            [e shareOPML];
        }]];
        [owner presentViewController:ask animated:YES completion:nil];
    }];
    UIAction *backup=[UIAction actionWithTitle:@"Back up outline…" image:[UIImage systemImageNamed:@"externaldrive"] identifier:nil handler:^(UIAction *a){
        Editor *e=owner;if(!e)return;
        if(e->field.markedTextRange)return;
        [e storeRow];
        NSData *snapshot=BookBytes(e->bookHandle);
        if(!snapshot){[e transferError:@"Couldn’t read the outline. Nothing was shared."];return;}
        BOOL eligible=e->snapshotMode && !e->labCopy && !e->local.locked && !e->local.unsaved;
        NSMutableDictionary *labels=[NSMutableDictionary dictionary];
        NSArray *keys=eligible?[e fileKeys:e->bookHandle labels:labels]:@[];
        NSDictionary *files=keys.count && snapshot.length+16<67108864?[e->local filesForKeys:keys budget:67108864-16-snapshot.length]:nil;
        NSDateFormatter *stamp=[NSDateFormatter new];stamp.locale=[NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];stamp.dateFormat=@"yyyy-MM-dd-HHmmss";
        NSString *base=[NSString stringWithFormat:@"Dotflowy%@-%@",[e->local.name isEqual:e->originalFile]?@"":@"-copy",[stamp stringFromDate:NSDate.date]];
        NSString *detail=blood_ios_trash_count(e->bookHandle)?@"Anyone with this .dfo file can read deleted bullets in Trash, locked notes and folded text. Attached files aren’t included. Export JSON instead to leave Trash out.":@"Anyone with the file can read hidden and folded text. A .dfo backup keeps links, Daily dates and the week start. It excludes attached files, device settings and Undo history.";
        if(!keys || (keys.count && !files))detail=@"Couldn’t prepare the files. Check storage and the 64 MB backup limit. An outline-only backup includes private notes and Trash, without attached files.";
        else if(keys.count && !files.count)detail=[[e fileSummary:files labels:labels bytes:snapshot.length] stringByAppendingString:@"\nAnyone with the backup can read private notes and Trash."];
        if(files.count){
            NSUInteger size=16+snapshot.length;
            for(NSString *key in files)size+=8+key.length+[files[key] length];
            detail=[[e fileSummary:files labels:labels bytes:size] stringByAppendingString:@"\n\nThis backup isn’t encrypted. Anyone with it can read hidden notes, Trash and any included files."];
        }
        UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Back up all pages?" message:detail preferredStyle:UIAlertControllerStyleAlert];
        [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
        if(files.count)[ask addAction:[UIAlertAction actionWithTitle:@"Outline and available files" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
            uint32_t header[]={0x31504644,0,(uint32_t)snapshot.length,(uint32_t)files.count};
            NSMutableData *pack=[NSMutableData dataWithBytes:header length:sizeof header];
            [pack appendData:snapshot];
            for(NSString *key in keys)if(files[key]){
                uint32_t n=(uint32_t)key.length,size=(uint32_t)[files[key] length];
                [pack appendBytes:&n length:4];[pack appendBytes:key.UTF8String length:n];
                [pack appendBytes:&size length:4];[pack appendData:files[key]];
            }
            if(!blood_ios_seal_pack(pack.mutableBytes,pack.length)){[e transferError:@"Couldn’t verify the backup. Nothing was shared."];return;}
            [e shareBytes:pack named:[base stringByAppendingPathExtension:@"dfpack"]];
        }]];
        [ask addAction:[UIAlertAction actionWithTitle:keys && !keys.count?@"Share backup":@"Outline only" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
            [e shareBytes:snapshot named:[base stringByAppendingPathExtension:@"dfo"]];
        }]];
        [e presentViewController:ask animated:YES completion:nil];
    }];
    restore.subtitle=@"Dotflowy backup or JSON snapshot";
    NSArray *actions=@[backup,restore,file,paste,share];
    if(snapshotMode){
        UIAction *json=[UIAction actionWithTitle:@"Export JSON copy…" image:[UIImage systemImageNamed:@"square.and.arrow.up"] identifier:nil handler:^(UIAction *a){
            Editor *e=owner;if(!e)return;
            UIAlertController *ask=[UIAlertController alertControllerWithTitle:@"Export all pages?" message:@"Anyone with the file can read locked and folded text, original IDs and metadata. JSON keeps the text of daily notes, but leaves out calendar links, the week start, Trash and attached files. Use a backup to keep those too." preferredStyle:UIAlertControllerStyleAlert];
            [ask addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
            [ask addAction:[UIAlertAction actionWithTitle:@"Share JSON" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
                uint8_t empty=0;
                uint32_t n=blood_ios_to_json(e->bookHandle,&empty,0);
                NSMutableData *data=[NSMutableData dataWithLength:n];
                if(!n||blood_ios_to_json(e->bookHandle,data.mutableBytes,n)!=n){[e transferError:@"Couldn’t export this copy."];return;}
                [e shareBytes:data named:@"Dotflowy-copy.json"];
            }]];
            [e presentViewController:ask animated:YES completion:nil];
        }];
        actions=labCopy || scribble || emptyDay || outlineQuery || [self pendingDayText]?@[json,backup,restore]:@[json,backup,restore,file,paste,share];
    }
    return [UIMenu menuWithTitle:@"Import & export" image:[UIImage systemImageNamed:@"arrow.up.arrow.down"] identifier:nil options:0 children:actions];
}
