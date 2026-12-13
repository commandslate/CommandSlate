// The page catalog: everything the deck catalog has (text, layout, inputs,
// media, charts) and the page parts beside it. An installed plugin's pages and
// deck widgets are drawn with it; a surface refuses anything else.
import { deckCatalog } from "../../plugins/_lib/catalog.ts";
import { PluginAccountsDialog } from "../_components/AccountsDialog.tsx";
import { PluginColorInput, PluginColorSwatch, PluginFileDrop } from "../_components/ColourParts.tsx";
import { PluginConnectPage } from "../_components/ConnectPage.tsx";
import { PluginFilterBar } from "../_components/FilterBar.tsx";
import { PluginItemDetail } from "../_components/ItemDetail.tsx";
import { PluginItemRow } from "../_components/ItemRow.tsx";
import { PluginNewItemDialog } from "../_components/NewItemDialog.tsx";
import { PluginAction, PluginNotice, PluginPageView, PluginSectionHeader, PluginSplit } from "../_components/PageParts.tsx";

export const PAGE_CATALOG_ID = "https://commandslate.ai/a2ui/catalogs/page/v1/catalog.json";

export const pageCatalog = deckCatalog.derive({
  catalogId: PAGE_CATALOG_ID,
  components: [
    // A list given replaces the whole set: every deck component, then the page parts.
    ...deckCatalog.components.keys(),
    PluginPageView,
    PluginAction,
    PluginNotice,
    PluginFilterBar,
    PluginSplit,
    PluginSectionHeader,
    PluginItemRow,
    PluginItemDetail,
    PluginConnectPage,
    PluginAccountsDialog,
    PluginNewItemDialog,
    PluginFileDrop,
    PluginColorSwatch,
    PluginColorInput,
  ],
});
