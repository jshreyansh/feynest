#import <Foundation/Foundation.h>
NS_ASSUME_NONNULL_BEGIN
// Deliberately Foundation-only: Swift 6.2 must never parse DAT's Swift 6.4 interface.
typedef void (^FeynestGlassesCompletion)(NSDictionary<NSString *, id> * _Nullable result, NSError * _Nullable error);
typedef NS_ENUM(NSInteger, FGCaptureStage) { FGCaptureStageJoining, FGCaptureStageTransferring, FGCaptureStageReceived, FGCaptureStageIdle };
@interface FeynestGlassesBridge : NSObject
@property(class, nonatomic, readonly) FeynestGlassesBridge *shared;
@property(nonatomic, copy, nullable) void (^onState)(NSDictionary<NSString *, id> *state);
@property(nonatomic, copy, nullable) void (^onError)(NSString *message);
@property(nonatomic, copy, nullable) void (^onCaptureStage)(FGCaptureStage stage);
- (void)configureIfNeeded;
- (BOOL)handleIncomingURL:(NSURL *)url;
- (NSDictionary<NSString *, id> *)getState;
- (void)registerGlasses:(FeynestGlassesCompletion)completion;
- (void)unregisterGlasses:(FeynestGlassesCompletion)completion;
- (void)checkCameraPermission:(FeynestGlassesCompletion)completion;
- (void)requestCameraPermission:(FeynestGlassesCompletion)completion;
- (void)startLiveVisionWithBackgroundCodec:(BOOL)useHvc1 completion:(FeynestGlassesCompletion)completion;
- (void)stopLiveVision:(FeynestGlassesCompletion)completion;
- (void)capturePhotoWithMaxWidth:(NSInteger)maxWidth quality:(double)quality completion:(FeynestGlassesCompletion)completion;
- (void)setKeepWarmForSeconds:(NSTimeInterval)seconds;
@end
NS_ASSUME_NONNULL_END
