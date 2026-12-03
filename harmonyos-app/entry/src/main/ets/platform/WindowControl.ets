import { window } from '@kit.ArkUI';

let activeWindow: window.Window | undefined = undefined;
let avoidAreaListener: ((data: window.AvoidAreaOptions) => void) | undefined = undefined;
let sizeChangeListener: ((size: window.Size) => void) | undefined = undefined;
let appliedImmersive: boolean | null = null;
let appliedBarDark: boolean | null = null;
let desiredImmersive: boolean = true;
let desiredDark: boolean = false;
let windowGeneration: number = 0;

function edgeDepthTop(rect: window.Rect): number {
  return rect.height > 0 ? Math.max(0, rect.top + rect.height) : 0;
}

function edgeDepthLeft(rect: window.Rect): number {
  return rect.width > 0 ? Math.max(0, rect.left + rect.width) : 0;
}

function edgeDepthBottom(rect: window.Rect, winHeight: number): number {
  if (rect.height <= 0) return 0;
  return winHeight > 0 ? Math.max(rect.height, winHeight - rect.top) : rect.height;
}

function edgeDepthRight(rect: window.Rect, winWidth: number): number {
  if (rect.width <= 0) return 0;
  return winWidth > 0 ? Math.max(rect.width, winWidth - rect.left) : rect.width;
}

export function syncMainWindowAvoidAreas(): void {
  const win = activeWindow;
  if (!win) return;
  try {
    const props = win.getWindowProperties();
    const winW = props?.windowRect?.width ?? 0;
    const winH = props?.windowRect?.height ?? 0;
    const sys = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
    const cutout = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT);
    const nav = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
    AppStorage.setOrCreate('topAvoidPx', Math.max(edgeDepthTop(sys.topRect), edgeDepthTop(cutout.topRect)));
    AppStorage.setOrCreate('bottomAvoidPx', Math.max(edgeDepthBottom(sys.bottomRect, winH), edgeDepthBottom(nav.bottomRect, winH)));
    AppStorage.setOrCreate('leftAvoidPx', Math.max(edgeDepthLeft(sys.leftRect), edgeDepthLeft(cutout.leftRect)));
    AppStorage.setOrCreate('rightAvoidPx', Math.max(edgeDepthRight(sys.rightRect, winW), edgeDepthRight(cutout.rightRect, winW)));
  } catch (_) {
    // Ignore transient avoid-area reads during window transitions.
  }
}

export function attachMainWindow(win: window.Window, initialDark: boolean): void {
  detachMainWindow();
  activeWindow = win;
  appliedImmersive = null;
  appliedBarDark = null;
  desiredDark = initialDark;
  avoidAreaListener = () => {
    if (activeWindow === win) syncMainWindowAvoidAreas();
  };
  sizeChangeListener = () => {
    if (activeWindow === win) syncMainWindowAvoidAreas();
  };
  try {
    win.on('avoidAreaChange', avoidAreaListener);
    win.on('windowSizeChange', sizeChangeListener);
  } catch (_) {}
  syncMainWindowAvoidAreas();
  applyWindowPreferences(desiredImmersive, desiredDark);
}

export function detachMainWindow(): void {
  const win = activeWindow;
  windowGeneration += 1;
  if (win) {
    if (avoidAreaListener) {
      try { win.off('avoidAreaChange', avoidAreaListener); } catch (_) {}
    }
    if (sizeChangeListener) {
      try { win.off('windowSizeChange', sizeChangeListener); } catch (_) {}
    }
  }
  avoidAreaListener = undefined;
  sizeChangeListener = undefined;
  activeWindow = undefined;
  appliedImmersive = null;
  appliedBarDark = null;
}

export function applyWindowPreferences(immersiveScroll: boolean, dark: boolean): void {
  desiredImmersive = immersiveScroll;
  desiredDark = dark;
  const win = activeWindow;
  if (!win) return;
  const gen = windowGeneration;

  if (appliedImmersive !== immersiveScroll) {
    win.setWindowLayoutFullScreen(immersiveScroll).then(() => {
      if (activeWindow === win && windowGeneration === gen) {
        appliedImmersive = immersiveScroll;
        syncMainWindowAvoidAreas();
      }
    }).catch(() => {});
  }

  if (appliedBarDark !== dark) {
    win.setWindowSystemBarProperties({
      statusBarColor: '#00000000',
      navigationBarColor: '#00000000',
      statusBarContentColor: dark ? '#F5F5F7' : '#141413',
      navigationBarContentColor: dark ? '#F5F5F7' : '#141413',
      enableStatusBarAnimation: true
    }).then(() => {
      if (activeWindow === win && windowGeneration === gen) {
        appliedBarDark = dark;
      }
    }).catch(() => {});
  }
}
