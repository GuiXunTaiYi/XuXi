import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { attachMainWindow, detachMainWindow, syncMainWindowAvoidAreas } from '../platform/WindowControl';

function extractTargetTab(want: Want | undefined): number | null {
  if (!want || !want.parameters) return null;
  const params = want.parameters;
  let candidate: Object | undefined = undefined;
  const rawParams = params['params'];
  if (typeof rawParams === 'string') {
    try {
      const parsed = JSON.parse(rawParams) as Record<string, Object>;
      if (parsed && typeof parsed === 'object') candidate = parsed['targetTab'];
    } catch (_) {}
  } else if (rawParams && typeof rawParams === 'object') {
    candidate = (rawParams as Record<string, Object>)['targetTab'];
  }
  if (candidate === undefined) {
    candidate = params['targetTab'];
  }
  if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate <= 3) {
    return candidate;
  }
  if (typeof candidate === 'string' && /^[0-3]$/.test(candidate.trim())) {
    return Number(candidate.trim());
  }
  return null;
}

function applyWantRoute(want: Want | undefined): void {
  const tab = extractTargetTab(want);
  if (tab === null) return;
  AppStorage.setOrCreate('launchTab', tab);
  AppStorage.setOrCreate('launchNonce', (AppStorage.get<number>('launchNonce') ?? 0) + 1);
}

export default class EntryAbility extends UIAbility {
  private activeStage: window.WindowStage | null = null;

  onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    applyWantRoute(want);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    applyWantRoute(want);
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    const isDark = this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    AppStorage.setOrCreate('systemDark', isDark);
    AppStorage.setOrCreate('foregroundTick', 0);
    AppStorage.setOrCreate('topAvoidPx', 0);
    AppStorage.setOrCreate('bottomAvoidPx', 0);
    AppStorage.setOrCreate('leftAvoidPx', 0);
    AppStorage.setOrCreate('rightAvoidPx', 0);

    this.activeStage = stage;
    this.loadMainPage(stage, isDark);
  }

  private async loadMainPage(stage: window.WindowStage, isDark: boolean): Promise<void> {
    try {
      const win = await stage.getMainWindow();
      if (this.activeStage !== stage) return;
      attachMainWindow(win, isDark);
    } catch (_) {
      // Content can still load if the first avoid-area read is unavailable.
    }
    if (this.activeStage !== stage) return;
    try {
      await stage.loadContent('pages/Index');
      if (this.activeStage === stage) syncMainWindowAvoidAreas();
    } catch (_) {
      hilog.error(0x0000, 'SubPulse', 'Unable to load pages/Index');
    }
  }

  onWindowStageDestroy(): void {
    this.activeStage = null;
    detachMainWindow();
  }

  onConfigurationUpdate(config: Configuration): void {
    if (config.colorMode !== undefined) {
      AppStorage.setOrCreate('systemDark', config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
    }
    syncMainWindowAvoidAreas();
    this.onForeground();
  }

  onForeground(): void {
    syncMainWindowAvoidAreas();
    AppStorage.setOrCreate('foregroundTick', (AppStorage.get<number>('foregroundTick') ?? 0) + 1);
  }
}
