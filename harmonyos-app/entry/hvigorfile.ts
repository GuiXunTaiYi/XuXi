import { HvigorPlugin } from '@ohos/hvigor';
import { hapTasks, OhosHapContext, OhosPluginId } from '@ohos/hvigor-ohos-plugin';

const offlineStore: HvigorPlugin = {
  pluginId: 'subpulse.offline-store',
  apply(node) {
    node.afterNodeEvaluate(() => {
      const hap = node.getContext(OhosPluginId.OHOS_HAP_PLUGIN) as OhosHapContext;
      // API 26 exposes the manifest on the module context for the selected product.
      let store = false;
      hap.targets((target) => {
        if (target.getTargetName() === 'store' && target.getCurrentProduct().getProductName() === 'store') {
          store = true;
        }
      });
      if (!store) return;

      const manifest = hap.getModuleJsonOpt();
      const entry = manifest.module.abilities?.find((ability) => ability.name === 'EntryAbility');
      const form = manifest.module.extensionAbilities?.find((ability) => ability.name === 'EntryFormAbility');
      const cards = form?.metadata?.find((item) => item.name === 'ohos.extension.form');
      if (!entry || !form || !cards) throw new Error('Missing entry or form metadata for the store target');

      manifest.module.deviceTypes = ['phone'];
      manifest.module.requestPermissions = manifest.module.requestPermissions?.filter(
        (permission) => permission.name !== 'ohos.permission.INTERNET');
      entry.label = '$string:app_name_store';
      form.label = '$string:app_name_store';
      cards.resource = '$profile:form_config_store';
      hap.setModuleJsonOpt(manifest);
    });
  }
};

export default {
  system: hapTasks,
  plugins: [offlineStore]
}
