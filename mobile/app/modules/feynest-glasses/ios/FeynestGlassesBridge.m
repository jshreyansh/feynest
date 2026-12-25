#import "FeynestGlassesBridge.h"
#import <UIKit/UIKit.h>
#import <CoreMedia/CoreMedia.h>
#import <VideoToolbox/VideoToolbox.h>
#import <CoreImage/CoreImage.h>
#import <math.h>
#ifndef FEYNEST_META_DAT_ENABLED
#define FEYNEST_META_DAT_ENABLED 0
#endif
#if FEYNEST_META_DAT_ENABLED
#import <MWDATCore/MWDATCore-Swift.h>
#import <MWDATCamera/MWDATCamera-Swift.h>
#endif

static NSError *FGError(NSString *message) {
  return [NSError errorWithDomain:@"FeynestGlasses" code:1 userInfo:@{NSLocalizedDescriptionKey:message}];
}
#if FEYNEST_META_DAT_ENABLED
// The SDK's own reason, with its domain and code: Swift errors bridge without a name.
static NSError *FGWrap(NSString *what,NSError *error) {
  return FGError([NSString stringWithFormat:@"%@: %@ (%@ %ld)",what,error.localizedDescription,error.domain,(long)error.code]);
}
// Names as in MWDATCamera-Swift.h. The app matches on them (glassesVision.ts), so keep them as they are.
static NSString *FGNamed(NSArray<NSString *> *names,NSInteger code) {return code>=0 && code<(NSInteger)names.count ? names[code] : [NSString stringWithFormat:@"code %ld",(long)code];}
static NSString *FGStreamErrorName(MWDATStreamError code) {
  return FGNamed(@[@"InternalError",@"DeviceNotFound",@"DeviceNotConnected",@"Timeout",@"VideoStreamingError",@"AudioStreamingError",@"PermissionDenied",@"HingesClosed",@"ThermalHot",@"BatteryLow",@"PeakPowerLimit",@"PhotoCaptureFailed",@"LocalNetworkPermissionDenied"],code);
}
static NSString *FGPhotoErrorName(MWDATPhotoError code) {
  return FGNamed(@[@"NotReady",@"CaptureFailure",@"SessionSetupFailed",@"Busy",@"ServiceUnavailable",@"PermissionDenied",@"DeviceHealthCritical",@"DeviceDisconnected"],code);
}
#endif
// How long each step may take. glassesVision.ts waits longer than FGCaptureSeconds, so the reason gets there.
static const int64_t FGPermissionSeconds=8;
static const int64_t FGCaptureSeconds=50;
#if FEYNEST_META_DAT_ENABLED
static const NSTimeInterval FGSessionCreateSeconds=5;
static const NSTimeInterval FGCameraCreateSeconds=3;
static const int64_t FGStreamSeconds=25;
static const int64_t FGPhotoSeconds=12;
#endif
static void FGMain(dispatch_block_t work) {if (NSThread.isMainThread) work(); else dispatch_async(dispatch_get_main_queue(),work);}
// SDK listeners may arrive concurrently, including after cancellation.
@interface FGOnce : NSObject
@property(nonatomic) NSLock *lock;
@property(nonatomic) BOOL finished;
@end
@implementation FGOnce
- (instancetype)init {if ((self=[super init])) _lock=[NSLock new];return self;}
- (BOOL)claim {[_lock lock];BOOL claimed=!_finished;_finished=YES;[_lock unlock];return claimed;}
@end

#if FEYNEST_META_DAT_ENABLED
// Serial software HEVC decoder: hardware decoder sessions cannot survive backgrounding.
@interface FGDecoder : NSObject {
  VTDecompressionSessionRef _decoder;
  CMVideoFormatDescriptionRef _format;
}
@property(nonatomic) CIContext *context;
- (UIImage *)imageForSample:(CMSampleBufferRef)sample;
@end
static void FGDecoded(void *ref, void *source, OSStatus status, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime pts, CMTime duration) {
  if (status==noErr && image && source) *((CVImageBufferRef *)source)=CVPixelBufferRetain(image);
}
@implementation FGDecoder
- (instancetype)init {if ((self=[super init])) _context=[CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer:@YES}];return self;}
- (void)reset {
  if (_decoder) {VTDecompressionSessionInvalidate(_decoder);CFRelease(_decoder);_decoder=NULL;}
  if (_format) {CFRelease(_format);_format=NULL;}
}
- (void)dealloc {[self reset];}
- (UIImage *)imageForSample:(CMSampleBufferRef)sample {
  CVImageBufferRef pixel=CMSampleBufferGetImageBuffer(sample);
  BOOL owns=NO;
  if (!pixel) {
    CMVideoFormatDescriptionRef format=CMSampleBufferGetFormatDescription(sample);
    if (!format) return nil;
    if (!_decoder || !_format || !CMFormatDescriptionEqual(format,_format)) {
      [self reset];_format=(CMVideoFormatDescriptionRef)CFRetain(format);
      VTDecompressionOutputCallbackRecord cb={FGDecoded,NULL};
      NSDictionary *spec=@{(__bridge NSString *)kVTVideoDecoderSpecification_EnableHardwareAcceleratedVideoDecoder:@NO};
      NSDictionary *attrs=@{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA)};
      if (VTDecompressionSessionCreate(NULL,format,(__bridge CFDictionaryRef)spec,(__bridge CFDictionaryRef)attrs,&cb,&_decoder)!=noErr) {[self reset];return nil;}
    }
    OSStatus status=VTDecompressionSessionDecodeFrame(_decoder,sample,0,&pixel,NULL);
    // No asynchronous decode flag: source points to this stack only until decode returns.
    owns=pixel!=NULL;
    if (status!=noErr) {if (owns) CVPixelBufferRelease(pixel);[self reset];return nil;}
  }
  if (!pixel) return nil;
  CIImage *ci=[CIImage imageWithCVPixelBuffer:pixel];
  CGImageRef cg=[_context createCGImage:ci fromRect:ci.extent];
  UIImage *result=cg ? [UIImage imageWithCGImage:cg] : nil;
  if (cg) CGImageRelease(cg);
  if (owns) CVPixelBufferRelease(pixel);
  return result;
}
@end
#endif

@interface FeynestGlassesBridge ()
@property(nonatomic) BOOL configured;
@property(nonatomic) NSString *permission;
@property(nonatomic) BOOL liveWanted;
@property(nonatomic) NSTimeInterval keepWarmSeconds;
@property(nonatomic) dispatch_source_t keepWarmTimer;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) dispatch_queue_t imageQueue;
@property(nonatomic) UIImage *latestImage;
@property(nonatomic) NSDate *latestAt;
@property(nonatomic) NSDate *frameAfter;
@property(nonatomic) dispatch_semaphore_t decodeSlots;
@property(nonatomic,copy) FeynestGlassesCompletion authorizationCompletion;
@property(nonatomic) NSUUID *authorizationID;
@property(nonatomic) NSMutableArray *observers;
@property(nonatomic,copy) FeynestGlassesCompletion streamReady;
@property(nonatomic,copy) FeynestGlassesCompletion captureCompletion;
@property(nonatomic) FGOnce *captureOnce;
@property(nonatomic) NSUUID *captureID;
@property(nonatomic) BOOL captureTriggered;
@property(nonatomic) NSInteger captureWidth;
@property(nonatomic) double captureQuality;
#if FEYNEST_META_DAT_ENABLED
@property(nonatomic) MWDATAutoDeviceSelector *selector;
@property(nonatomic) MWDATDeviceSession *session;
@property(nonatomic) MWDATCamera *camera;
@property(nonatomic) NSMutableArray<ObjC_AnyListenerToken *> *deviceTokens;
@property(nonatomic) ObjC_AnyListenerToken *sessionToken;
@property(nonatomic) NSError *firstCameraError;
@property(nonatomic) BOOL photoFallback;
@property(nonatomic) MWDATPhoto *standalonePhoto;
@property(nonatomic) FGDecoder *decoder;
#endif
@end
@implementation FeynestGlassesBridge
+ (instancetype)shared {static FeynestGlassesBridge *value;static dispatch_once_t once;dispatch_once(&once,^{value=[self new];});return value;}
- (instancetype)init {
  if ((self=[super init])) {_permission=@"unknown";_decodeSlots=dispatch_semaphore_create(2);_observers=[NSMutableArray new];_imageQueue=dispatch_queue_create("si.feynest.glasses.images",DISPATCH_QUEUE_SERIAL);
#if FEYNEST_META_DAT_ENABLED
    _deviceTokens=[NSMutableArray new];_decoder=[FGDecoder new];
#endif
  }return self;
}
- (void)report:(NSError *)error {if (error && self.onError) self.onError(error.localizedDescription);}
- (void)emit {if (self.onState) self.onState([self getState]);}
- (void)captureStage:(FGCaptureStage)stage {if (self.onCaptureStage) self.onCaptureStage(stage);}
- (void)cancelKeepWarm {if (self.keepWarmTimer) {dispatch_source_cancel(self.keepWarmTimer);self.keepWarmTimer=nil;}}
- (void)setKeepWarmForSeconds:(NSTimeInterval)seconds {FGMain(^{self.keepWarmSeconds=isfinite(seconds)?MIN(MAX(seconds,0),180):0;if(self.keepWarmSeconds==0){[self cancelKeepWarm];if(!self.liveWanted && !self.captureID)[self teardown];}else{
#if FEYNEST_META_DAT_ENABLED
  if(self.camera && !self.liveWanted && !self.captureID)[self scheduleKeepWarmExpiry];
#endif
}});}
- (void)scheduleKeepWarmExpiry {
  [self cancelKeepWarm];
#if FEYNEST_META_DAT_ENABLED
  if(self.keepWarmSeconds<=0 || self.liveWanted || self.captureID || !self.camera)return;
#else
  if(self.keepWarmSeconds<=0 || self.liveWanted || self.captureID)return;
#endif
  dispatch_source_t timer=dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER,0,0,dispatch_get_main_queue());self.keepWarmTimer=timer;
  dispatch_source_set_timer(timer,dispatch_time(DISPATCH_TIME_NOW,(int64_t)(self.keepWarmSeconds*NSEC_PER_SEC)),DISPATCH_TIME_FOREVER,100*NSEC_PER_MSEC);
  __weak typeof(self) weak=self;dispatch_source_set_event_handler(timer,^{typeof(self) self=weak;if(!self || self.keepWarmTimer!=timer)return;self.keepWarmTimer=nil;[self teardown];[self captureStage:FGCaptureStageIdle];});dispatch_resume(timer);
}
- (void)configureIfNeeded {
  if (!NSThread.isMainThread) {FGMain(^{[self configureIfNeeded];});return;}
#if FEYNEST_META_DAT_ENABLED
  if (self.configured) return;
  NSError *error=nil;[MWDATWearables configure:&error];
  if (error) {[self report:error];return;}
  self.configured=YES;
  __weak typeof(self) weak=self;
  for (NSString *name in @[NSNotification.wearablesRegistrationStateChanged,NSNotification.wearablesDevicesChanged]) {
    id token=[NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){[weak observeDevices];[weak emit];}];
    [self.observers addObject:token];
  }
  id background=[NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){
    typeof(self) self=weak;
    if (self.liveWanted && self.camera && self.camera.stream.config.videoCodec==MWDATVideoCodecRaw) {
      [self stopInternal];self.liveWanted=YES;[self authorizedStream:YES completion:^(NSDictionary *r,NSError *e){if(e){self.liveWanted=NO;[self report:e];}[self emit];}];
    } else if (self.captureID && !self.photoFallback && self.camera && self.camera.stream.config.videoCodec==MWDATVideoCodecRaw) {
      // Locked or switched away while a photo is being taken: raw frames stop there, HEVC goes on.
      FeynestGlassesCompletion ready=self.streamReady;self.captureTriggered=NO;self.frameAfter=nil;[self openStream:YES completion:ready];
    } else if(!self.liveWanted && !self.captureID && self.camera){[self cancelKeepWarm];dispatch_after(dispatch_time(DISPATCH_TIME_NOW,15*NSEC_PER_SEC),dispatch_get_main_queue(),^{if(!self.liveWanted && !self.captureID)[self teardown];});}
  }];[self.observers addObject:background];
  [self observeDevices];
#endif
}
- (BOOL)handleIncomingURL:(NSURL *)url {
  BOOL matching=NO;
  for (NSURLQueryItem *item in [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].queryItems) if ([item.name isEqualToString:@"metaWearablesAction"]) matching=YES;
  if (!matching) return NO;
#if FEYNEST_META_DAT_ENABLED
  [self configureIfNeeded];if (!self.configured) return NO;
  [MWDATWearables.sharedInstance handleUrl:url completionHandler:^(BOOL handled,NSError *error){FGMain(^{[self report:error];[self emit];});}];return YES;
#else
  return NO;
#endif
}
- (NSDictionary *)getState {
  if (!NSThread.isMainThread) {__block NSDictionary *value;dispatch_sync(dispatch_get_main_queue(),^{value=[self getState];});return value;}
  [self configureIfNeeded];
  NSMutableArray *devices=[NSMutableArray new];NSString *registration=@"unavailable",*session=@"idle",*stream=@"stopped";id active=NSNull.null;
#if FEYNEST_META_DAT_ENABLED
  if (self.configured) {
    registration=@[@"unavailable",@"unregistered",@"registering",@"registered"][MIN((NSUInteger)MWDATWearables.sharedInstance.registrationState,3)];
    for (NSString *identifier in MWDATWearables.sharedInstance.devices) {
      MWDATDevice *d=[MWDATWearables.sharedInstance deviceForIdentifier:identifier];if (!d) continue;
      [devices addObject:@{@"id":identifier,@"name":d.nameOrId,@"linkState":@[@"disconnected",@"connecting",@"connected"][MIN((NSUInteger)d.linkState,2)],@"compatible":@(d.compatibility==MWDATCompatibilityCompatible)}];
      if ([identifier isEqualToString:self.session.deviceIdentifier ?: self.selector.activeDevice]) active=d.nameOrId;
    }
  }
  if (self.session) session=@[@"idle",@"starting",@"started",@"paused",@"stopping",@"stopped"][MIN((NSUInteger)self.session.state,5)];
  if (self.camera) stream=@[@"stopped",@"waitingForDevice",@"starting",@"streaming",@"paused",@"stopping"][MIN((NSUInteger)self.camera.stream.state,5)];
#endif
  return @{@"available":@(self.configured),@"registrationState":registration,@"devices":devices,@"activeDeviceName":active,@"sessionState":session,@"streamState":stream,@"cameraPermission":self.permission,@"liveVisionActive":@(self.liveWanted && [stream isEqualToString:@"streaming"] && [session isEqualToString:@"started"])};
}
#if FEYNEST_META_DAT_ENABLED
- (void)observeDevices {
  for (ObjC_AnyListenerToken *token in self.deviceTokens) [token cancel];[self.deviceTokens removeAllObjects];
  __weak typeof(self) weak=self;
  for (NSString *identifier in MWDATWearables.sharedInstance.devices) {
    MWDATDevice *device=[MWDATWearables.sharedInstance deviceForIdentifier:identifier];
    if (!device) continue;
    [self.deviceTokens addObject:[device addLinkStateListener:^(MWDATLinkState state){FGMain(^{[weak emit];});}]];
    [self.deviceTokens addObject:[device addCompatibilityListener:^(MWDATCompatibility state){FGMain(^{[weak emit];});}]];
  }
}
#endif
- (BOOL)ensure:(FeynestGlassesCompletion)completion {
  [self configureIfNeeded];if (!self.configured) {completion(nil,FGError(@"Meta glasses SDK unavailable or not configured in this build"));return NO;}return YES;
}
- (void)registerGlasses:(FeynestGlassesCompletion)completion {FGMain(^{
  if (![self ensure:completion]) return;
#if FEYNEST_META_DAT_ENABLED
  [MWDATWearables.sharedInstance startRegistrationWithCompletionHandler:^(NSError *error){FGMain(^{[self emit];completion(error?nil:[self getState],error);});}];
#endif
});}
- (void)unregisterGlasses:(FeynestGlassesCompletion)completion {FGMain(^{
  if (![self ensure:completion]) return;[self stopInternal];
#if FEYNEST_META_DAT_ENABLED
  [MWDATWearables.sharedInstance startUnregistrationWithCompletionHandler:^(NSError *error){FGMain(^{self.permission=@"unknown";[self emit];completion(error?nil:[self getState],error);});}];
#endif
});}
- (void)permissionRequest:(BOOL)request completion:(FeynestGlassesCompletion)completion {FGMain(^{
  if (![self ensure:completion]) return;
#if FEYNEST_META_DAT_ENABLED
  void (^handler)(MWDATPermissionStatus,NSError *)=^(MWDATPermissionStatus status,NSError *error){FGMain(^{if(!error) self.permission=status==MWDATPermissionStatusGranted?@"granted":@"denied";[self emit];completion(error?nil:@{@"status":self.permission},error ? FGWrap(@"Couldn't check the glasses camera permission",error) : nil);});};
  if(request) [MWDATWearables.sharedInstance requestPermission:MWDATPermissionCamera completionHandler:handler];
  else [MWDATWearables.sharedInstance checkPermissionStatus:MWDATPermissionCamera completionHandler:handler];
#endif
});}
- (void)checkCameraPermission:(FeynestGlassesCompletion)completion {[self permissionRequest:NO completion:completion];}
- (void)requestCameraPermission:(FeynestGlassesCompletion)completion {[self permissionRequest:YES completion:completion];}
- (void)startLiveVisionWithBackgroundCodec:(BOOL)useHvc1 completion:(FeynestGlassesCompletion)completion {FGMain(^{
  if (![self ensure:completion]) return;
  if (self.captureID || self.streamReady || self.authorizationCompletion) {completion(nil,FGError(@"A glasses camera operation is already in progress (Busy)"));return;}
  if (self.liveWanted) {completion([self getState],nil);return;}
  self.liveWanted=YES;
  [self authorizedStream:useHvc1 completion:^(NSDictionary *result,NSError *error){if (error) self.liveWanted=NO;[self emit];completion(result,error);}];
});}
// The one permission check before the camera opens, for live vision and for a photo alike.
// Only a real "denied" stops here. The check itself asks the glasses, so it can fail or stall while
// the camera would work (a busy link during a call); the SDK still enforces the permission.
- (void)authorizedStream:(BOOL)useHvc1 completion:(FeynestGlassesCompletion)completion {
  self.authorizationCompletion=completion;self.authorizationID=NSUUID.UUID;NSUUID *identifier=self.authorizationID;
  void (^proceed)(void)=^{
    if (![identifier isEqual:self.authorizationID]) return;
    self.authorizationCompletion=nil;self.authorizationID=nil;
#if FEYNEST_META_DAT_ENABLED
    if (MWDATWearables.sharedInstance.registrationState!=MWDATRegistrationStateRegistered) {completion(nil,FGError(@"Register your glasses before using the camera (NotRegistered)"));return;}
    [self openStream:useHvc1 completion:completion];
#else
    completion(nil,FGError(@"Meta glasses SDK disabled"));
#endif
  };
  [self checkCameraPermission:^(NSDictionary *r,NSError *error){
    if (![identifier isEqual:self.authorizationID]) return;
    if (!error && ![r[@"status"] isEqual:@"granted"]) {self.authorizationCompletion=nil;self.authorizationID=nil;completion(nil,FGError(@"Allow the glasses camera before using it (PermissionDenied)"));return;}
    if (error) NSLog(@"[FeynestGlasses] camera permission check failed, trying the camera anyway: %@",error);
    proceed();
  }];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,FGPermissionSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),proceed);
}
#if FEYNEST_META_DAT_ENABLED
// Glasses that are connected and compatible right now. A new MWDATAutoDeviceSelector learns its device
// asynchronously, so asking it straight away finds none.
- (NSString *)connectedDevice {
  for (NSString *identifier in MWDATWearables.sharedInstance.devices) {
    MWDATDevice *device=[MWDATWearables.sharedInstance deviceForIdentifier:identifier];
    if (device.linkState==MWDATLinkStateConnected && device.compatibility==MWDATCompatibilityCompatible) return identifier;
  }
  return nil;
}
- (void)openStream:(BOOL)hvc1 completion:(FeynestGlassesCompletion)completion {
  [self teardown];self.streamReady=completion;
  NSUInteger generation=self.generation;
  // Kept alive between tries, so it has found its device by the time it's needed as a fallback.
  self.selector=[MWDATAutoDeviceSelector new];
  [self openSession:hvc1 generation:generation until:[NSDate dateWithTimeIntervalSinceNow:FGSessionCreateSeconds]];
  // The first photo makes iOS ask for Local Network and to join the glasses' Wi-Fi: leave time to answer.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,FGStreamSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{
    if(self.generation!=generation || !self.streamReady || self.photoFallback) return;
    [self cameraFailed:FGError([NSString stringWithFormat:@"The glasses camera didn't start in time (Timeout, %@)",[self stage]]) fallback:YES];
  });
}
// Creates the session, trying again while no device is ready or the last session is still closing (sessionAlreadyExists).
- (void)openSession:(BOOL)hvc1 generation:(NSUInteger)generation until:(NSDate *)deadline {
  if (self.generation!=generation || self.session) return;
  NSError *error=nil;MWDATDeviceSession *session=nil;NSString *identifier=[self connectedDevice];
  if (identifier) session=[MWDATWearables.sharedInstance createSessionForDeviceIdentifier:identifier error:&error];
  else if (self.selector.activeDevice) session=[MWDATWearables.sharedInstance createSessionWithDeviceSelector:self.selector error:&error];
  if (!session) {
    if (deadline.timeIntervalSinceNow>0) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW,300*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[self openSession:hvc1 generation:generation until:deadline];});
      return;
    }
    [self failStream:error ? FGWrap(@"Couldn't open a glasses session",error) : FGError(@"No connected, compatible glasses were found (DeviceNotConnected)")];return;
  }
  self.session=session;
  __weak typeof(self) weak=self;
  // A listener can be told "stopped" or "idle" before anything has started: only a session that was active can end.
  __block BOOL active=NO,ready=NO;
  self.sessionToken=[session addStateListener:^(MWDATDeviceSessionState state){FGMain(^{
    typeof(self) self=weak;if(!self || self.generation!=generation) return;
    [self emit];
    if (state==MWDATDeviceSessionStateStarting || state==MWDATDeviceSessionStateStarted || state==MWDATDeviceSessionStatePaused) active=YES;
    // A tap on the glasses pauses the session. Someone waiting for a photo wants it running.
    if (state==MWDATDeviceSessionStatePaused && self.captureID) [self.session resume];
    if (state!=MWDATDeviceSessionStateStopped || !active) return;
    if (!self.liveWanted && !self.streamReady && !self.captureID) return;
    // The start handler or the camera says why (not worn, too hot, folded). Give it a moment before the vague reason.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(ready?500:1000)*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
      if(self.generation==generation) [self failStream:self.firstCameraError ?: FGError(ready?@"The glasses ended the camera session (SessionStopped)":@"The glasses session ended before it was ready (SessionStopped)")];
    });
  });}];
  [session startAndWaitUntilReadyWithCompletionHandler:^(NSError *error){FGMain(^{
    typeof(self) self=weak;if (!self || self.generation!=generation) return;
    if (error) {[self failStream:FGWrap(@"The glasses session didn't start",error)];return;}
    active=YES;ready=YES;
    [self openCamera:hvc1 generation:generation until:[NSDate dateWithTimeIntervalSinceNow:FGCameraCreateSeconds]];
  });}];
}
- (void)openCamera:(BOOL)hvc1 generation:(NSUInteger)generation until:(NSDate *)deadline {
  if (self.generation!=generation || self.camera) return;
  // 7 fps is one of DAT's valid rates (2, 7, 15, 24, 30). Raw frames only arrive in the foreground; HEVC in both.
  MWDATStreamConfiguration *config=[[MWDATStreamConfiguration alloc] initWithVideoCodec:(hvc1 || UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)?MWDATVideoCodecHvc1:MWDATVideoCodecRaw resolution:MWDATStreamingResolutionMedium frameRate:7];
  NSError *error=nil;self.camera=[self.session addCameraWithConfig:config error:&error];
  if (!self.camera) {
    // nil without an error means the session isn't started yet.
    if (!error && deadline.timeIntervalSinceNow>0) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW,250*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[self openCamera:hvc1 generation:generation until:deadline];});
      return;
    }
    [self failStream:error ? FGWrap(@"Couldn't open the glasses camera",error) : FGError([NSString stringWithFormat:@"The glasses camera wasn't ready (NotReady, %@)",[self stage]])];return;
  }
  __weak typeof(self) weak=self;
  __block BOOL active=NO;
  MWDATStream *stream=self.camera.stream;
  stream.onStateChanged=^(MWDATStreamState state){FGMain(^{
    typeof(self) self=weak;if (!self || self.generation!=generation) return;
    [self emit];
    if (self.photoFallback) {if (state==MWDATStreamStateStopped) [self startPhoto:generation];return;}
    if (state!=MWDATStreamStateStopped && state!=MWDATStreamStateStopping) active=YES;
    if (state==MWDATStreamStateStreaming) {FeynestGlassesCompletion ready=self.streamReady;self.streamReady=nil;if(ready) ready([self getState],nil);[self triggerCapture];}
    else if (state==MWDATStreamStateStopped && active && (self.streamReady || self.captureID || self.liveWanted)) {
      // onError may come just after, with the reason.
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW,500*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        if(self.generation==generation && !self.photoFallback) [self cameraFailed:self.firstCameraError ?: FGError(@"The glasses camera stopped (StreamStopped)") fallback:YES];
      });
    }
  });};
  stream.onPhotoData=^(MWDATPhotoData *photo){UIImage *image=photo.image;FGMain(^{
    typeof(self) self=weak;if(!self || self.generation!=generation || !self.captureTriggered) return;
    if(image) [self finishCaptureImage:image error:nil];
    else {NSLog(@"[FeynestGlasses] the photo couldn't be decoded; using a video frame");self.frameAfter=NSDate.date;[self finishWithFrame];}
  });};
  stream.onError=^(MWDATStreamError code){FGMain(^{if(weak.generation==generation) [weak streamError:code];});};
  stream.onVideoFrame=^(MWDATVideoFrame *frame){
    typeof(self) self=weak;if(!self) return;
    // Bound retained buffers; decoder skips invalid reference frames until a keyframe.
    if (dispatch_semaphore_wait(self.decodeSlots,DISPATCH_TIME_NOW)!=0) return;
    CMSampleBufferRef copy=NULL;
    if(CMSampleBufferCreateCopy(kCFAllocatorDefault,frame.sampleBuffer,&copy)!=noErr) {dispatch_semaphore_signal(self.decodeSlots);return;}
    dispatch_async(self.imageQueue,^{
      UIImage *image=[self.decoder imageForSample:copy];CFRelease(copy);dispatch_semaphore_signal(self.decodeSlots);
      if(!image) return;
      FGMain(^{if(self.generation==generation){self.latestImage=image;self.latestAt=NSDate.date;[self finishWithFrame];}});
    });
  };
  [stream start];[self emit];
}
- (void)streamError:(MWDATStreamError)code {
  NSError *error=FGError([NSString stringWithFormat:@"Glasses camera stream error (%@)",FGStreamErrorName(code)]);
  NSLog(@"[FeynestGlasses] %@, %@",error.localizedDescription,[self stage]);
  if (self.photoFallback) return;
  switch (code) {
    // "Unspecified error, the stream can continue regardless"; and no audio is asked for. If the stream does end, this is why.
    case MWDATStreamErrorInternalError: case MWDATStreamErrorAudioStreamingError:
      if (!self.firstCameraError) self.firstCameraError=error;
      return;
    // Only that photo failed. A frame will do; live vision goes on either way.
    case MWDATStreamErrorPhotoCaptureFailed:
      if (!self.captureTriggered) return;
      self.frameAfter=NSDate.date;[self finishWithFrame];
      if (!self.captureID) return;
      if (self.liveWanted) [self finishCaptureImage:nil error:error]; else [self cameraFailed:error fallback:YES];
      return;
    case MWDATStreamErrorTimeout: case MWDATStreamErrorVideoStreamingError:
      [self cameraFailed:error fallback:YES];return;
    default: [self cameraFailed:error fallback:NO];return;
  }
}
// The stream couldn't give a photo. A one-off photo gets a second way: DAT's standalone photo capture,
// on the same session. Not while live vision holds the camera: the two can't run together.
- (void)cameraFailed:(NSError *)error fallback:(BOOL)fallback {
  // Something the SDK said earlier and played down may be the real reason: keep both.
  NSError *earlier=self.firstCameraError;
  if (earlier && earlier!=error) error=FGError([NSString stringWithFormat:@"%@; before that: %@",error.localizedDescription,earlier.localizedDescription]);
  if (!fallback || !self.captureID || self.liveWanted || self.photoFallback || !self.camera || self.session.state!=MWDATDeviceSessionStateStarted) {[self failStream:error];return;}
  NSLog(@"[FeynestGlasses] %@; trying standalone photo capture",error.localizedDescription);
  self.firstCameraError=error;self.photoFallback=YES;self.captureTriggered=NO;self.streamReady=nil;
  NSUInteger generation=self.generation;
  if (self.camera.stream.state==MWDATStreamStateStopped) {[self startPhoto:generation];return;}
  [self.camera.stream stop];
  // Starts once the stream says it has stopped, or here if it never does.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,2*NSEC_PER_SEC),dispatch_get_main_queue(),^{[self startPhoto:generation];});
}
- (void)startPhoto:(NSUInteger)generation {
  if (self.generation!=generation || !self.captureID || self.standalonePhoto) return;
  __weak typeof(self) weak=self;
  void (^fail)(NSString *)=^(NSString *reason){
    typeof(self) self=weak;if(!self || self.generation!=generation || !self.captureID) return;
    // The first reason leads: it's the one that says what's wrong.
    [self failStream:FGError([NSString stringWithFormat:@"%@; then standalone photo failed (%@)",self.firstCameraError.localizedDescription,reason])];
  };
  MWDATPhoto *photo=self.camera.photo;self.standalonePhoto=photo;__weak MWDATPhoto *weakPhoto=photo;__block BOOL asked=NO;
  photo.onError=^(MWDATPhotoError code){FGMain(^{fail(FGPhotoErrorName(code));});};
  photo.onPhotoCaptured=^(MWDATPhotoCaptureData *data){UIImage *image=[UIImage imageWithData:data.imageData];FGMain(^{
    if(!image) {fail(@"unreadable image");return;}
    if(weak.generation==generation) [weak finishCaptureImage:image error:nil];
  });};
  photo.onStateChanged=^(MWDATPhotoState state){FGMain(^{
    if(weak.generation!=generation || asked || state!=MWDATPhotoStateStarted) return;
    asked=YES;[weakPhoto capturePhotoWithResolution:MWDATPhotoResolutionLarge quality:MWDATPhotoQualityMedium];
  });};
  [photo start];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,FGPhotoSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{fail(@"timed out");});
}
- (NSString *)stage {NSDictionary *s=[self getState];return [NSString stringWithFormat:@"session %@, stream %@",s[@"sessionState"],s[@"streamState"]];}
- (void)failStream:(NSError *)error {
  NSLog(@"[FeynestGlasses] camera failed: %@, %@",error.localizedDescription,[self stage]);
  FeynestGlassesCompletion ready=self.streamReady;self.streamReady=nil;
  [self finishCaptureImage:nil error:error];self.liveWanted=NO;[self teardown];[self report:error];[self emit];if(ready) ready(nil,error);
}
#endif
- (void)teardown {
  [self cancelKeepWarm];
  self.generation++;
#if FEYNEST_META_DAT_ENABLED
  self.camera.stream.onStateChanged=nil;self.camera.stream.onPhotoData=nil;self.camera.stream.onVideoFrame=nil;self.camera.stream.onError=nil;
  MWDATPhoto *photo=self.standalonePhoto;photo.onStateChanged=nil;photo.onPhotoCaptured=nil;photo.onError=nil;[photo stop];
  self.photoFallback=NO;self.standalonePhoto=nil;self.firstCameraError=nil;
  [self.camera stop];self.camera=nil;[self.sessionToken cancel];self.sessionToken=nil;[self.session stop];self.session=nil;self.selector=nil;
  dispatch_async(self.imageQueue,^{[self.decoder reset];});
#endif
  self.latestImage=nil;self.latestAt=nil;
}
- (void)stopInternal {
  [self cancelKeepWarm];
  FeynestGlassesCompletion authorization=self.authorizationCompletion;self.authorizationCompletion=nil;self.authorizationID=nil;
  FeynestGlassesCompletion ready=self.streamReady;self.streamReady=nil;self.liveWanted=NO;
  [self finishCaptureImage:nil error:FGError(@"Glasses camera stopped")];[self teardown];
  if(authorization) authorization(nil,FGError(@"Glasses camera stopped"));
  if(ready) ready(nil,FGError(@"Glasses camera stopped"));[self emit];
}
- (void)stopLiveVision:(FeynestGlassesCompletion)completion {FGMain(^{[self stopInternal];completion([self getState],nil);});}
- (void)capturePhotoWithMaxWidth:(NSInteger)maxWidth quality:(double)quality completion:(FeynestGlassesCompletion)completion {FGMain(^{
  if (![self ensure:completion]) return;
  if (self.captureID || self.streamReady || self.authorizationCompletion) {completion(nil,FGError(@"A glasses camera operation is already in progress (Busy)"));return;}
  self.captureID=NSUUID.UUID;self.captureOnce=[FGOnce new];self.captureCompletion=completion;self.captureTriggered=NO;
  [self cancelKeepWarm];
#if FEYNEST_META_DAT_ENABLED
  [self captureStage:self.camera.stream.state==MWDATStreamStateStreaming?FGCaptureStageTransferring:FGCaptureStageJoining];
#else
  [self captureStage:FGCaptureStageJoining];
#endif
  self.captureWidth=MIN(MAX(maxWidth>0?maxWidth:1280,160),2560);self.captureQuality=isfinite(quality)?MIN(MAX(quality,0.1),1):0.8;
  NSUUID *identifier=self.captureID;
  // Longer than every step below put together, bar the retries: a step that fails says why before this does.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,FGCaptureSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{
    if(![identifier isEqual:self.captureID]) return;
#if FEYNEST_META_DAT_ENABLED
    [self finishCaptureImage:nil error:self.firstCameraError ?: FGError([NSString stringWithFormat:@"The glasses didn't take a photo in time (Timeout, %@)",[self stage]])];
#else
    [self finishCaptureImage:nil error:FGError(@"The glasses didn't take a photo in time (Timeout)")];
#endif
  });
#if FEYNEST_META_DAT_ENABLED
  // Already streaming means already allowed.
  if (self.camera.stream.state==MWDATStreamStateStreaming) {[self triggerCapture];return;}
#endif
  [self authorizedStream:self.liveWanted completion:^(NSDictionary *result,NSError *openError){if([identifier isEqual:self.captureID]) {if(openError)[self finishCaptureImage:nil error:openError];else [self triggerCapture];}}];
});}
- (void)triggerCapture {
#if FEYNEST_META_DAT_ENABLED
  if (!self.captureID || self.captureTriggered || self.camera.stream.state!=MWDATStreamStateStreaming) return;
  self.captureTriggered=YES;[self captureStage:FGCaptureStageTransferring];NSUUID *identifier=self.captureID;
  if (!self.liveWanted && self.latestImage && -self.latestAt.timeIntervalSinceNow<1.5) { [self finishCaptureImage:self.latestImage error:nil]; return; }
  [self askForPhoto:identifier tries:6];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,FGPhotoSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{
    if(![identifier isEqual:self.captureID] || self.photoFallback) return;
    NSError *error=FGError([NSString stringWithFormat:@"The glasses' camera is on but sent no photo (Timeout, %@)",[self stage]]);
    if (self.liveWanted) [self finishCaptureImage:nil error:error]; else [self cameraFailed:error fallback:YES];
  });
#endif
}
#if FEYNEST_META_DAT_ENABLED
// NO means no fast link is held yet, or a capture is under way: ask again for a moment.
// A fresh video frame stands in when the still never comes.
- (void)askForPhoto:(NSUUID *)identifier tries:(NSInteger)tries {
  if (![identifier isEqual:self.captureID] || !self.captureTriggered || self.photoFallback) return;
  BOOL accepted=self.camera.stream.state==MWDATStreamStateStreaming && [self.camera.stream capturePhotoWithFormat:MWDATPhotoCaptureFormatJpeg];
  if (!accepted && tries>1) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,500*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[self askForPhoto:identifier tries:tries-1];});
    return;
  }
  NSTimeInterval wait=accepted?6:0;
  self.frameAfter=[NSDate dateWithTimeIntervalSinceNow:wait];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(int64_t)(wait*NSEC_PER_SEC)),dispatch_get_main_queue(),^{if([identifier isEqual:self.captureID]) [self finishWithFrame];});
}
- (void)finishWithFrame {
  if (!self.captureID || !self.captureTriggered || !self.frameAfter || self.frameAfter.timeIntervalSinceNow>0) return;
  if (self.latestImage && -self.latestAt.timeIntervalSinceNow<2) [self finishCaptureImage:self.latestImage error:nil];
}
#endif
- (void)finishCaptureImage:(UIImage *)image error:(NSError *)error {
  if (!self.captureID || ![self.captureOnce claim]) return;
  FeynestGlassesCompletion completion=self.captureCompletion;NSInteger width=self.captureWidth;double quality=self.captureQuality;
  BOOL succeeded=image!=nil && error==nil;self.captureID=nil;self.captureCompletion=nil;self.captureOnce=nil;self.captureTriggered=NO;self.frameAfter=nil;
  if (!self.liveWanted) {self.streamReady=nil;self.authorizationCompletion=nil;self.authorizationID=nil;if(succeeded && self.keepWarmSeconds>0)[self scheduleKeepWarmExpiry];else [self teardown];}
  [self captureStage:succeeded?FGCaptureStageReceived:FGCaptureStageIdle];
  if(error || !image) {completion(nil,error ?: FGError(@"Glasses returned no image"));return;}
  dispatch_async(self.imageQueue,^{@autoreleasepool {
    CGFloat ratio=MIN(1.0,(CGFloat)width/image.size.width);CGSize size=CGSizeMake(MAX(1,round(image.size.width*ratio)),MAX(1,round(image.size.height*ratio)));
    UIGraphicsImageRendererFormat *format=[UIGraphicsImageRendererFormat defaultFormat];format.scale=1;format.opaque=YES;
    UIGraphicsImageRenderer *renderer=[[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
    UIImage *scaled=[renderer imageWithActions:^(UIGraphicsImageRendererContext *context){[image drawInRect:(CGRect){CGPointZero,size}];}];
    NSData *jpeg=UIImageJPEGRepresentation(scaled,quality);NSError *writeError=nil;
    NSURL *url=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSString stringWithFormat:@"feynest-glasses-%@.jpg",NSUUID.UUID.UUIDString]]];
    if (!jpeg || ![jpeg writeToURL:url options:NSDataWritingAtomic error:&writeError]) {FGMain(^{completion(nil,writeError ?: FGError(@"Could not encode glasses photo"));});return;}
    NSDictionary *result=@{@"uri":url.absoluteString,@"base64":[jpeg base64EncodedStringWithOptions:0],@"width":@((NSInteger)size.width),@"height":@((NSInteger)size.height),@"mime":@"image/jpeg",@"bytes":@(jpeg.length)};
    FGMain(^{completion(result,nil);});
  }});
}
@end
