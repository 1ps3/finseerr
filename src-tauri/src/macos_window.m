#ifdef __APPLE__
#import <AppKit/AppKit.h>

// Switches a frameless Tauri NSWindow cleanly between:
// - Full Console Mode (is_compact == 0):
//     Shows native traffic light buttons and sets FullScreenPrimary so macOS
//     fullscreen, Mission Control, and tiling managers treat it as a standard window.
// - Compact Floating Mode (is_compact == 1):
//     Hides native traffic lights and marks the window MoveToActiveSpace +
//     FullScreenAuxiliary (hidesOnDeactivate = NO) so tiling window managers
//     like AeroSpace keep it floating and never force-tile it.
void macos_set_compact_window_style(void *ns_window_ptr, int is_compact) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    dispatch_async(dispatch_get_main_queue(), ^{
        [win setTitleVisibility:NSWindowTitleHidden];
        [win setTitlebarAppearsTransparent:YES];

        NSButton *closeBtn = [win standardWindowButton:NSWindowCloseButton];
        NSButton *minBtn   = [win standardWindowButton:NSWindowMiniaturizeButton];
        NSButton *zoomBtn  = [win standardWindowButton:NSWindowZoomButton];
        BOOL hide = is_compact ? YES : NO;
        if (closeBtn) [closeBtn setHidden:hide];
        if (minBtn)   [minBtn setHidden:hide];
        if (zoomBtn)  [zoomBtn setHidden:hide];

        if (is_compact) {
            [win setCollectionBehavior:NSWindowCollectionBehaviorMoveToActiveSpace
                                     | NSWindowCollectionBehaviorFullScreenAuxiliary];
            [win setHidesOnDeactivate:NO];
        } else {
            [win setCollectionBehavior:NSWindowCollectionBehaviorFullScreenPrimary];
            [win setResizeIncrements:NSMakeSize(1.0, 1.0)];
        }
        [win invalidateShadow];
    });
}

void macos_set_window_aspect_ratio(void *ns_window_ptr, double ratio) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (ratio > 0.25 && ratio < 5.0) {
            [win setContentAspectRatio:NSMakeSize(ratio * 1000.0, 1000.0)];
        } else {
            [win setResizeIncrements:NSMakeSize(1.0, 1.0)];
        }
    });
}
#endif
