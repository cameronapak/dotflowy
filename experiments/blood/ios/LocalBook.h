#import <sqlite3.h>
#import <zlib.h>

static NSData *BookBytes(uint64_t h){
    uint8_t dummy=0;
    uint32_t n=blood_ios_book_snapshot(h,&dummy,0);
    if(!n)return nil;
    NSMutableData *data=[NSMutableData dataWithLength:n];
    return blood_ios_book_snapshot(h,data.mutableBytes,n)==n?data:nil;
}
static NSURL *BookDirectory(void){
    return [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:nil];
}
static NSData *ReadBlob(sqlite3_stmt *q,int column){
    int n=sqlite3_column_bytes(q,column);
    const void *p=n>0 && n<=67108864?sqlite3_column_blob(q,column):NULL;
    return p?[NSData dataWithBytes:p length:n]:nil;
}
// A row replacement belongs to one specific base. The CRC covers the row ID,
// the base's Blood checksum, generation and complete UTF-16 replacement.
typedef struct { uint32_t magic,check,baseCRC,row; uint64_t generation; } RowEdit;
static uint32_t EditCRC(NSData *bytes){return (uint32_t)crc32(0,(const Bytef *)bytes.bytes+8,(uInt)bytes.length-8);}
static uint64_t DecodeBook(NSData *data,NSData *base,sqlite3_int64 generation){
    if(!data)return 0;
    RowEdit edit;
    if(data.length<sizeof edit)return 0;
    memcpy(&edit,data.bytes,sizeof edit);
    if(edit.magic!=0x01454644)return blood_ios_restore(data.bytes,data.length);
    if(!edit.row || edit.generation!=generation || data.length%2 || data.length>sizeof edit+32768 ||
       base.length<40 || edit.baseCRC!=((const uint32_t *)base.bytes)[1] || edit.check!=EditCRC(data))return 0;
    uint64_t h=blood_ios_restore(base.bytes,base.length);
    if(!h)return 0;
    const uint16_t *text=(const uint16_t *)((const uint8_t *)data.bytes+sizeof edit);
    NSData *snapshot=blood_ios_mutate(h,edit.row,0,text,(data.length-sizeof edit)/2)==edit.row?BookBytes(h):nil;
    blood_ios_drop_book(h);
    return snapshot?blood_ios_restore(snapshot.bytes,snapshot.length):0;
}

@interface LocalBook : NSObject
@property(nonatomic,copy) NSString *name;
@property(nonatomic,copy) NSString *status;
@property(nonatomic) BOOL locked;
@property(nonatomic) BOOL unsaved;
@property(nonatomic,readonly) sqlite3_int64 revision;
@property(nonatomic,copy) NSDictionary<NSString *,NSData *> *pendingFiles;
@property(nonatomic,copy) NSString *savingSession;
@property(nonatomic,copy) NSString *savedSession;
#if TARGET_OS_SIMULATOR
@property(nonatomic,copy) NSDictionary *lab;
#endif
@end
@implementation LocalBook {
    sqlite3 *db;
    sqlite3_int64 generation;
    NSData *checkpoint;
    uint32_t activeEdit;
    NSData *lastDelta;
    CFTimeInterval lastInput;
    BOOL installed[2];
}
- (sqlite3_int64)revision { return generation; }
- (void)dealloc { if(db)sqlite3_close(db); }
- (NSArray *)versions {
    if(!db)return nil;
    sqlite3_stmt *q=NULL;
    if(sqlite3_prepare_v2(db,"SELECT c.generation,c.body,b.body,c.slot FROM copies c LEFT JOIN bases b ON c.slot=b.slot ORDER BY c.generation DESC",-1,&q,NULL)!=SQLITE_OK)return nil;
    NSMutableArray *versions=[NSMutableArray array];
    int rc;
    while((rc=sqlite3_step(q))==SQLITE_ROW){
        sqlite3_int64 g=sqlite3_column_int64(q,0);
        NSData *body=ReadBlob(q,1),*base=ReadBlob(q,2);
        uint64_t h=g>0 && g%2==sqlite3_column_int(q,3)?DecodeBook(body,base,g):0;
        NSData *snapshot=h?BookBytes(h):nil;
        if(h)blood_ios_drop_book(h);
        [versions addObject:@{@"generation":@(g),@"data":snapshot?:NSData.data,@"base":base?:NSData.data}];
    }
    sqlite3_finalize(q);
    return rc==SQLITE_DONE?versions:nil;
}
- (uint64_t)open:(NSString *)name seed:(uint64_t)seed {
    self.name=name; self.locked=YES; self.status=@"Cannot open local outline";
    NSURL *file=[BookDirectory() URLByAppendingPathComponent:name];
    if(!file || sqlite3_open_v2(file.fileSystemRepresentation,&db,SQLITE_OPEN_READWRITE|(seed?SQLITE_OPEN_CREATE:0),NULL)!=SQLITE_OK)return 0;
    if(sqlite3_exec(db,"PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS copies(slot INTEGER PRIMARY KEY, generation INTEGER NOT NULL, body BLOB NOT NULL); CREATE TABLE IF NOT EXISTS bases(slot INTEGER PRIMARY KEY,body BLOB NOT NULL); CREATE TABLE IF NOT EXISTS attachments(name TEXT PRIMARY KEY,body BLOB NOT NULL)",NULL,NULL,NULL)!=SQLITE_OK)return 0;
    sqlite3_stmt *receipt=NULL;
    if(sqlite3_exec(db,"CREATE TABLE IF NOT EXISTS reflection(slot INTEGER PRIMARY KEY,session TEXT NOT NULL)",NULL,NULL,NULL)!=SQLITE_OK ||
       sqlite3_prepare_v2(db,"SELECT session FROM reflection WHERE slot=1",-1,&receipt,NULL)!=SQLITE_OK)return 0;
    int result=sqlite3_step(receipt);
    if(result==SQLITE_ROW)self.savedSession=[NSString stringWithUTF8String:(const char *)sqlite3_column_text(receipt,0)];
    sqlite3_finalize(receipt);
    if(result!=SQLITE_ROW && result!=SQLITE_DONE)return 0;
#if TARGET_OS_SIMULATOR
    sqlite3_stmt *meta=NULL;
    if(sqlite3_prepare_v2(db,"SELECT body FROM lab WHERE slot=1",-1,&meta,NULL)==SQLITE_OK && sqlite3_step(meta)==SQLITE_ROW){
        NSData *data=ReadBlob(meta,0);
        id saved=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
        if([saved isKindOfClass:NSDictionary.class] && [saved[@"origin"] isKindOfClass:NSArray.class])self.lab=saved;
    }
    sqlite3_finalize(meta);
#endif
    NSArray *versions=[self versions];
    if(!versions)return 0;
    if(!versions.count && seed){ self.locked=NO; [self save:seed]; return seed; }
    for(NSDictionary *v in versions){
        NSData *data=v[@"data"]; if(!data.length)continue;
        uint64_t h=blood_ios_restore(data.bytes,data.length); if(!h)continue;
        generation=[v[@"generation"] longLongValue]; checkpoint=data;
        self.locked=v!=versions.firstObject;
        self.status=self.locked?@"Backup · Read only":@"Saved on this device";
        if(seed)blood_ios_drop_book(seed);
        return h;
    }
    for(NSDictionary *v in versions){
        NSData *data=v[@"base"]; if(!data.length)continue;
        uint64_t h=blood_ios_restore(data.bytes,data.length); if(!h)continue;
        self.status=@"Backup · Read only";
        if(seed)blood_ios_drop_book(seed);
        return h;
    }
    self.status=@"No readable copy · Data preserved"; return 0;
}
- (BOOL)hasAttachment:(NSString *)key {
    sqlite3_stmt *q=NULL;
    BOOL found=sqlite3_prepare_v2(db,"SELECT 1 FROM attachments WHERE name=?1 AND length(body) BETWEEN 1 AND 10000000",-1,&q,NULL)==SQLITE_OK &&
        sqlite3_bind_text(q,1,key.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_ROW;
    sqlite3_finalize(q);return found;
}
- (NSData *)attachment:(NSString *)key {
    sqlite3_stmt *q=NULL;
    NSData *data=nil;
    if(sqlite3_prepare_v2(db,"SELECT body FROM attachments WHERE name=?1 AND length(body) BETWEEN 1 AND 10000000",-1,&q,NULL)==SQLITE_OK &&
       sqlite3_bind_text(q,1,key.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_ROW)data=ReadBlob(q,0);
    sqlite3_finalize(q);return data;
}
// A missing reference is reportable. A storage error must stop the export.
- (NSDictionary *)filesForKeys:(NSArray *)keys budget:(NSUInteger)budget {
    NSMutableDictionary *files=[NSMutableDictionary dictionary];
    sqlite3_stmt *q=NULL;
    if(sqlite3_prepare_v2(db,"SELECT body FROM attachments WHERE name=?1",-1,&q,NULL)!=SQLITE_OK)return nil;
    BOOL ok=YES;
    for(NSString *key in keys){
        if(sqlite3_reset(q)!=SQLITE_OK || sqlite3_bind_text(q,1,key.UTF8String,-1,SQLITE_TRANSIENT)!=SQLITE_OK){ok=NO;break;}
        int rc=sqlite3_step(q);
        if(rc==SQLITE_DONE)continue;
        if(rc!=SQLITE_ROW){ok=NO;break;}
        NSUInteger size=sqlite3_column_bytes(q,0),cost=size+key.length+8;
        if(!size || size>10000000 || cost>budget){ok=NO;break;}
        NSData *data=ReadBlob(q,0);
        if(data.length!=size){ok=NO;break;}
        budget-=cost;files[key]=data;
    }
    sqlite3_finalize(q);return ok?files:nil;
}
- (void)save:(uint64_t)h { [self save:h row:0 text:nil]; }
- (void)save:(uint64_t)h row:(uint32_t)row text:(NSString *)text {
    if(self.locked)return;
    // Rebase before the first character on a different row, not after it.
    if(row && lastDelta && !self.unsaved && (row!=activeEdit || CACurrentMediaTime()-lastInput>60)){
        uint64_t prior=DecodeBook(lastDelta,checkpoint,generation);
        checkpoint=prior?BookBytes(prior):nil;
        if(prior)blood_ios_drop_book(prior);
        activeEdit=0; installed[0]=installed[1]=NO;
    }
    // A failed structure save must never be followed by a delta against an old tree.
    BOOL incremental=row && text && !self.unsaved && checkpoint && (!activeEdit || activeEdit==row) && checkpoint.length<=67108864-49152;
    self.unsaved=YES; self.status=@"Not saved · Tap to retry";
    if(generation==INT64_MAX)return;
    sqlite3_int64 next=generation+1;
    int slot=next%2;
    NSData *body=nil;
    if(incremental){
        NSData *raw=[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
        if(!raw || raw.length>32768)return;
        RowEdit header={0x01454644,0,((const uint32_t *)checkpoint.bytes)[1],row,next};
        NSMutableData *delta=[NSMutableData dataWithBytes:&header length:sizeof header];
        [delta appendData:raw]; ((RowEdit *)delta.mutableBytes)->check=EditCRC(delta); body=delta;
    }else body=BookBytes(h);
    if(!body || sqlite3_exec(db,"BEGIN IMMEDIATE",NULL,NULL,NULL)!=SQLITE_OK)return;
    sqlite3_stmt *q=NULL;
    BOOL ok=sqlite3_prepare_v2(db,"SELECT coalesce(max(generation),0) FROM copies",-1,&q,NULL)==SQLITE_OK && sqlite3_step(q)==SQLITE_ROW && sqlite3_column_int64(q,0)==generation;
    sqlite3_finalize(q); q=NULL;
    // Preferences can still contain the draft after a crash. Commit a single
    // receipt with the new child, never the draft text or a list of sessions.
    if(ok && self.savingSession){
        ok=sqlite3_prepare_v2(db,"INSERT OR REPLACE INTO reflection VALUES (1,?1)",-1,&q,NULL)==SQLITE_OK &&
           sqlite3_bind_text(q,1,self.savingSession.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_DONE;
        sqlite3_finalize(q);q=NULL;
    }
#if TARGET_OS_SIMULATOR
    // Keep picker intent in the same transaction as the new sibling links.
    // No sync metadata is included in a portable backup or a restored copy.
    if(ok && self.lab){
        NSData *payload=[NSJSONSerialization dataWithJSONObject:self.lab options:0 error:nil];
        ok=payload.length && payload.length<=67108864 && sqlite3_exec(db,"CREATE TABLE IF NOT EXISTS lab(slot INTEGER PRIMARY KEY,body BLOB NOT NULL)",NULL,NULL,NULL)==SQLITE_OK &&
           sqlite3_prepare_v2(db,"INSERT OR REPLACE INTO lab VALUES (1,?1)",-1,&q,NULL)==SQLITE_OK &&
           sqlite3_bind_blob(q,1,payload.bytes,(int)payload.length,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_DONE;
        sqlite3_finalize(q);q=NULL;
    }
#endif
    // Publish the bytes and the first reference in one transaction. Removing
    // a reference must leave the original available for Undo and Recovery.
    if(ok && self.pendingFiles.count){
        ok=sqlite3_prepare_v2(db,"SELECT coalesce(sum(length(body)),0) FROM attachments",-1,&q,NULL)==SQLITE_OK && sqlite3_step(q)==SQLITE_ROW;
        sqlite3_int64 used=ok?sqlite3_column_int64(q,0):0;
        sqlite3_finalize(q);q=NULL;
        ok=ok && sqlite3_prepare_v2(db,"INSERT INTO attachments VALUES (?1,?2)",-1,&q,NULL)==SQLITE_OK;
        for(NSString *name in self.pendingFiles){
            NSData *data=self.pendingFiles[name];
            used+=data.length;
            ok=ok && data.length>0 && data.length<=10000000 && used<=250000000 &&
               sqlite3_reset(q)==SQLITE_OK && sqlite3_bind_text(q,1,name.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK &&
               sqlite3_bind_blob(q,2,data.bytes,(int)data.length,SQLITE_STATIC)==SQLITE_OK &&
               sqlite3_step(q)==SQLITE_DONE && sqlite3_changes(db)==1;
            if(!ok)break;
        }
        sqlite3_finalize(q);q=NULL;
    }
    if(ok && incremental && !installed[slot]){
        ok=sqlite3_prepare_v2(db,"INSERT OR REPLACE INTO bases VALUES (?1,?2)",-1,&q,NULL)==SQLITE_OK && sqlite3_bind_int(q,1,slot)==SQLITE_OK && sqlite3_bind_blob(q,2,checkpoint.bytes,(int)checkpoint.length,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_DONE;
        sqlite3_finalize(q); q=NULL;
    }else if(ok && !incremental){
        ok=sqlite3_prepare_v2(db,"DELETE FROM bases WHERE slot=?1",-1,&q,NULL)==SQLITE_OK && sqlite3_bind_int(q,1,slot)==SQLITE_OK && sqlite3_step(q)==SQLITE_DONE;
        sqlite3_finalize(q); q=NULL;
    }
    ok=ok && sqlite3_prepare_v2(db,"INSERT OR REPLACE INTO copies VALUES (?1,?2,?3)",-1,&q,NULL)==SQLITE_OK && sqlite3_bind_int(q,1,slot)==SQLITE_OK && sqlite3_bind_int64(q,2,next)==SQLITE_OK && sqlite3_bind_blob(q,3,body.bytes,(int)body.length,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(q)==SQLITE_DONE;
    sqlite3_finalize(q);
    if(!ok || sqlite3_exec(db,"COMMIT",NULL,NULL,NULL)!=SQLITE_OK){sqlite3_exec(db,"ROLLBACK",NULL,NULL,NULL);return;}
    if(self.savingSession)self.savedSession=self.savingSession;
    if(incremental){activeEdit=row;installed[slot]=YES;lastDelta=body;lastInput=CACurrentMediaTime();}
    else {checkpoint=body;activeEdit=0;lastDelta=nil;installed[0]=installed[1]=NO;}
    generation=next; self.unsaved=NO; self.status=@"Saved on this device";
}
@end
