---
description: "Enable experimental interactive A2UI v1.0 surfaces in the chat client."
kind: "package-bundle"
---

# @deepseek-ai/dsh-a2ui-bundle

English | [中文](README.zh.md)

## Summary

This optional bundle composes the trusted-catalog A2UI v1.0 browser renderer, the `a2ui_render` host tool, settled ```a2ui Markdown fences and `userAction` steering. Shipped profiles leave it disabled. Select it in Plugins to enable it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

In Web or Desktop, open Plugins → More → Experimental plugins and enable **A2UI surfaces**. The switch adds the `ui-a2ui` client row and the `tool-a2ui-render` host row to the profile; switching it off removes both.

Agents can call `a2ui_render` or answer with a settled ```a2ui fence containing a JSON `createSurface`/`updateComponents` payload. Only the closed trusted catalog renders: layout and display components (`Column`, `Row`, `Card`, `Text`, `Badge`, `Metric`, `DataTable`, `DiffSummary`, `Tabs`, `Divider`, `AcEvidenceReport`) plus interactive controls (`Button`, `TextField`, `Select`, `Checkbox`, `Form`). Buttons and forms send structured `userAction` events to the active Session as steering prompts. Malformed JSON, streaming fences and uncatalogued components fall back to the ordinary code block.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) inserts the `ui-a2ui` browser plugin ([`client-ui-a2ui`](../client-ui-a2ui/README.md)) and the `tool-a2ui-render` host tool ([`tool-a2ui-render`](../tool-a2ui-render/README.md)). Optional-bundle installation makes the packages available to management without selecting them in default profiles. The client plugin registers the `a2ui` key into `conversation.chat.markdown.fence` and the `a2ui_render` key into `tool.call.toolview`; the host tool validates payloads with the same trusted-catalog envelope gate.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`client-ui-a2ui`](../client-ui-a2ui/README.md)
- [`tool-a2ui-render`](../tool-a2ui-render/README.md)

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [`a2ui_render` tool](../tool-a2ui-render/README.md), which owns model context and results.

#### KV Cache effect

Enabling the bundle adds the `a2ui_render` tool schema and the `a2ui-ui` skill to the request; the browser renderer itself adds no request content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The catalog is closed and read-only apart from the interactive controls; there is no chart, list, image, link or slider component, and `functionCall` actions have no remote executor.
- Steering requires an open Session binding. With the Session closed the click reports a visible error and nothing is queued.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
