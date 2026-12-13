// The deck catalog as the React client draws it: protocol/a2ui-deck-catalog.json's
// components, each over src/renderer/ui, and its functions. A surface built
// on it refuses any other component and any undeclared property.
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";

import { PluginChart } from "../_components/Chart.tsx";
import { PluginColorInput, PluginColorSwatch } from "../_components/Color.tsx";
// --- Interactive containers group ---
import { PluginAccordion, PluginHotkey, PluginMenu, PluginPopover, PluginSplitter, PluginStepper, PluginTooltip } from "../_components/Containers.tsx";
import { PluginEChart } from "../_components/EChart.tsx";
import { PluginFileDrop } from "../_components/FileDrop.tsx";
import { PluginCanvas } from "../_components/Canvas.tsx";
import { PluginBadge, PluginDivider, PluginIcon, PluginProgress, PluginStat, PluginText } from "../_components/Content.tsx";
import { PluginButton, PluginCheckBox, PluginChoicePicker, PluginSlider, PluginTextField } from "../_components/Inputs.tsx";
import { PluginCard, PluginColumn, PluginList, PluginModal, PluginRow, PluginTabs } from "../_components/Layout.tsx";
import { PluginAudioPlayer, PluginImage, PluginVideo } from "../_components/Media.tsx";
// --- Display group ---
import { PluginAvatar, PluginCodeBlock, PluginDiffBlock, PluginEmptyState, PluginKeyValue, PluginSkeleton, PluginTimeline, PluginTimer } from "../_components/Display.tsx";
// --- Inputs group ---
import { PluginDateRange, PluginDateTimeInput } from "../_components/DateInputs.tsx";
import { PluginCodeEditor, PluginMarkdownEditor } from "../_components/EditorInputs.tsx";
import {
  PluginNumberStepper,
  PluginRadioGroup,
  PluginRangeSlider,
  PluginSegmentedControl,
  PluginSelect,
  PluginSwitch,
  PluginTagInput,
} from "../_components/InputsGroup.tsx";
// --- end Inputs group ---
import { BASIC_FUNCTIONS, CopyTextImplementation, OpenUrlImplementation } from "./apis.ts";
import { installCopyOnWrite } from "./dataModelWrites.ts";
import { DECK_CATALOG_ID } from "./limits.ts";
// --- Interactive (data) group ---
import { PluginBoard } from "../_components/Board.tsx";
import { PluginCalendar } from "../_components/Calendar.tsx";
import { PluginTable } from "../_components/DataTable.tsx";
import { PluginTree } from "../_components/DataTree.tsx";
import { PluginSortableList } from "../_components/SortableList.tsx";

// Every surface on this catalog: a write leaves the values bound components already hold as they were (dataModelWrites.ts).
installCopyOnWrite();

export const deckCatalog = basicCatalog.derive({
  catalogId: DECK_CATALOG_ID,
  components: [
    PluginText,
    PluginImage,
    PluginIcon,
    PluginVideo,
    PluginAudioPlayer,
    PluginRow,
    PluginColumn,
    PluginList,
    PluginCard,
    PluginTabs,
    PluginDivider,
    PluginModal,
    PluginButton,
    PluginCheckBox,
    PluginTextField,
    PluginChoicePicker,
    PluginSlider,
    PluginBadge,
    PluginStat,
    PluginProgress,
    PluginChart,
    PluginEChart,
    PluginColorSwatch,
    PluginColorInput,
    PluginFileDrop,
    // --- Display group ---
    PluginCodeBlock,
    PluginDiffBlock,
    PluginAvatar,
    PluginKeyValue,
    PluginTimeline,
    PluginEmptyState,
    PluginSkeleton,
    PluginTimer,
    // --- Canvas group ---
    PluginCanvas,
    // --- Inputs group ---
    PluginDateTimeInput,
    PluginDateRange,
    PluginSwitch,
    PluginSelect,
    PluginSegmentedControl,
    PluginRadioGroup,
    PluginNumberStepper,
    PluginTagInput,
    PluginRangeSlider,
    PluginCodeEditor,
    PluginMarkdownEditor,
    // --- end Inputs group ---
    // --- Interactive containers group ---
    PluginAccordion,
    PluginMenu,
    PluginPopover,
    PluginTooltip,
    PluginStepper,
    PluginSplitter,
    PluginHotkey,
    // --- Interactive (data) group ---
    PluginTable,
    PluginTree,
    PluginSortableList,
    PluginBoard,
    PluginCalendar,
  ],
  functions: [...BASIC_FUNCTIONS, OpenUrlImplementation, CopyTextImplementation],
});
