import { getDefaultModelDescriptor, getModelDescriptor, listModelDescriptors } from "./catalog";
import { getProviderById } from "./registry";
import { resolveLocalOnly } from "./router";

export interface SelectableModel {
  /** `provider:model`. */
  id: string;
  name: string;
  provider: string;
  local: boolean;
}

/** True when this model may be picked: it is set up, and local if it has to be. */
export function isSelectableModel(id: string): boolean {
  const model = getModelDescriptor(id);
  return Boolean(model?.configured && (!resolveLocalOnly() || model.locality === "local"));
}

/** The models of every provider that is set up. One that does not answer is left out. */
export async function listSelectableModels(): Promise<SelectableModel[]> {
  const fallback = getDefaultModelDescriptor();
  const providers = listModelDescriptors().filter((item) => isSelectableModel(item.id));
  const lists = await Promise.allSettled(
    providers.map(async ({ providerId }) => {
      const names = (await getProviderById(providerId)?.models()) ?? [];
      return names.map((name) => `${providerId}:${name}`);
    }),
  );
  const ids = new Set([
    ...(isSelectableModel(fallback.id) ? [fallback.id] : []),
    ...lists.flatMap((list) => (list.status === "fulfilled" ? list.value.sort() : [])),
  ]);
  return [...ids].flatMap((id) => {
    const model = getModelDescriptor(id);
    if (!model) return [];
    return [
      { id, name: model.model, provider: model.providerId, local: model.locality === "local" },
    ];
  });
}
