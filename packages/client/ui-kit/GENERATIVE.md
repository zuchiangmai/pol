# Generative controls

Apps import `@pol/ui-kit/generative`. The host draws a single action in the conversation when a service requests input or confirmation. A question that needs a sentence stays a text message.

## Ownership

- The service chooses the action and supplies data. Keep permissions, owner checks, expiry, capacity and replay protection in the service.
- The app checks the schema, maps labels into the current locale and connects handlers to existing commands. It owns the draft and can keep it when the community changes styles. Render only known controls. Do not pass instructions, HTML, URLs or event handlers from a model into JSX.
- The kit owns layout, keyboard interaction, feedback and theme variables. It imports no app code. The built-in types are a local catalog, with no dependency on a particular agent protocol.

## Compose a surface

`GeneratedCard` wraps independently handled actions. Use `GeneratedForm` for a single submit path. Choose a kind from `authorization`, `handoff`, `secret_input`, `form`, `approval`, or `receipt`. Use `ConnectionControl` for a status row, with an optional `peer` at a handoff. Use `GeneratedActions` for the buttons and mark the primary action with `data-generated-primary`.

`GeneratedField` accepts a `GeneratedFieldSpec`, value and change handler. Supported controls include text, textarea, number, datetime-local, boolean, readonly, select, cards, slots and stepper. Slots and cards group native radios with visible labels, optional detail and disabled states. Options use stable values independent of language. The app re-evaluates availability and calls `generatedFieldValid` before enabling confirmation. Convert user-local date and time values to the command's representation at the app boundary.

```tsx
const field = {
  type: "slots",
  label: t("Time"),
  required: true,
  options: slots.map(slot => ({
    value: slot.id,
    label: slot.label,
    detail: slot.available ? t("Available") : t("Full"),
    disabled: !slot.available
  }))
} as const;

return saved ? (
  <GeneratedReceipt>{receipt}</GeneratedReceipt>
) : (
  <GeneratedForm kind="approval" state={busy ? "working" : error ? "failed" : "pending"}
    onSubmit={e => {
      e.preventDefault();
      if (!busy && generatedFieldValid(field, value)) void confirm(value);
    }}>
    <GeneratedField field={field} value={value} onChange={v => setValue(String(v))} />
    {error && <div role="alert">{error}</div>}
    <GeneratedActions>
      <button type="button" disabled={busy} onClick={cancel}>{t("Cancel")}</button>
      <button type="submit" data-generated-primary="" disabled={busy || !generatedFieldValid(field, value)}>
        {t("Book")}
      </button>
    </GeneratedActions>
  </GeneratedForm>
);
```

Use `SecretControl` inside a card for passwords or tokens. It owns a separate form, clears the input before invoking its submit handler, and never returns a secret to the generic value model. Keep secrets out of messages, receipts, application logs and persistent drafts.

## Bind plugin inputs

Read the current command's argument descriptor with `readInteraction` from `@pol/app-kit`. Use only the validated controls and field references that match the command. Commands still decide permissions, availability, screening and outcomes. Keep UI state scoped to the active owner, Bot, job and action.

The controls below are imported from `@pol/ui-kit/generative`. They take `label`, `value`, `onChange`, optional `required`, `disabled`, `t` and `className`. The host supplies the translated label, validates all required fields before submission and owns the draft. Pass an explicit `type="button"` when adding an action inside a form. Only the final confirmation submits it.

| Control | Host input and state | Behavior |
| --- | --- | --- |
| `GeneratedDateRange` | `{ start?, end? }` in epoch milliseconds, optional `endRequired`, `startLabel`, `endLabel` | Shows two local date and time fields, checks ordering and emits the edited range. Keep any shortcut selection synchronized with both timestamps. |
| `GeneratedPeoplePicker` | A list of stable IDs, `options` with value and label, optional `max` and `allowManual` | Search by name or identifier. Arrow keys and Enter select a result. A typed handle or DID can be added when manual entry is allowed. Use `max={1}` for single selection. The plugin resolves identities and checks membership. |
| `GeneratedPlacePicker` | Venue text with an optional coordinate pair, plus the plugin's `maxLength` | A local schematic world map allows coarse pin placement. Use arrow keys for one degree, Shift and arrows for hundredths, or enter exact coordinates. Only Use Pin appends the coordinates to the text. No geolocation, geocoding or tile requests are made. |
| `GeneratedFilePicker` | A transient `GeneratedFile` or undefined, `maxBytes`, and `onBusyChange` | Reads PNG, JPEG, GIF and WebP images locally. Checks size, signature, declared type and browser decoding when supported. Replacement, removal and cancellation discard stale reads. Disable confirmation during reads. |
| `GeneratedQuestionnaire` | Live `FormField[]`, current answer dictionary and optional `showErrors` | Reuses the embedded form renderer for ratings, short and long text, contact information, URLs and choices. The host owns submission. Validate and normalize with `validateFormAnswers` and `normalizeFormAnswers` from `@pol/app-kit` using the current definition. |

For an image, bind the selected `Uint8Array` directly to the plugin's bytes field on explicit confirmation, mapping the type and name only where declared. Keep raw bytes, object URLs, contact data and private answers out of model messages and feedback. Discard pending files on an identity change. A local preview does not establish upload success.

## Style a community

The host can put `data-generated-theme="garden"` on a parent element. An unstyled parent inherits the city's UI tokens. Hosts can add another scoped rule to their trusted stylesheet.

```css
[data-generated-theme="studio"] {
  --ui-gen-action: var(--ui-ink);
  --ui-gen-action-text: var(--ui-raised);
  --ui-gen-radius: var(--ui-radius-md);
  --ui-gen-input-radius: var(--ui-radius-sm);
  --ui-gen-button-radius: var(--ui-radius-sm);
  --ui-gen-padding: var(--ui-space-4);
  --ui-gen-gap: var(--ui-space-3);
  --ui-gen-shadow: none;
}
```

Check reduced motion, light and dark contrast, touch targets and full keyboard operation. A theme should change no permission, command, chosen option or signature. Test availability again at submit time. An ambiguous delivery requires checking the destination before retrying.

## Use the Pol catalog

The framework-neutral adapter lives in `@pol/app-kit`. The renderer and its surface helpers are available from `@pol/ui-kit/generative`. Other clients can interpret the same checked data using their own native controls.

The adapter accepts an A2UI 1.0 subset with catalog ID `pol:generative-v1`. Use `applySurface(previous, message)` for createSurface, updateComponents, updateDataModel and deleteSurface. Keep a separate model per trusted conversation and surface ID. A column arranges child IDs. Text, Choices (cards or slots), Comparison and BarChart read flat bindings such as `{"@path":"/rows"}`. Use stable unique labels for series. A surface supports up to 32 components and 24 rows per series. Clear a data key with null. Remove a child from the parent to hide it, or delete the entire surface. Reject unsupported messages and keep the last valid view. Leave the text fallback visible.

For example an Agent can attach this optional visual to the body of a `deliver_draft` report.

```json
{
  "markdown": "The hall has four more seats than the garden.",
  "visual": {
    "kind": "comparison",
    "unit": "seats",
    "rows": [
      { "label": "Garden", "value": 8, "detail": "14:00" },
      { "label": "Hall", "value": 12, "detail": "14:00" }
    ]
  }
}
```

Use `kind: "chart"` for a bar chart. `reportActivity(id, visual)` builds an AG-UI ACTIVITY_SNAPSHOT of type a2ui-surface. `readActivity(activity, id)` validates its a2ui_operations. Bind `GeneratedSurface` to the result. Its onSelect receives a checked selection. Local selection updates do not call the model or authorize writes. Keep the command, target and current proposal outside untrusted component descriptions. Never derive permission from a label.

For actions, pass alternatives under `propose_actions.actions[].choices` with stable id, label and args. Use the same subset of editable argument keys for all choices. Validate the selected inputs again against the current command descriptor before signing. Handle authentication in a dedicated control. Exclude secrets from both choices and defaults.

## Observe a Demos conversation

Use `const unsubscribe = model.watchAgent(job, emit)` for the active personal job. Call unsubscribe when the view unmounts. The projection ends on a change of user, city, Bot or job. Handle text deltas, replacement messages, tool status, activity, state and terminal events. Tool events omit original arguments. Resolve an interrupt only through the current question or confirmation handler. Match the call ID and validate the response against the current pending action. These are local events over the existing Demos transport. Remote AG-UI clients still require a server adapter.

### Reference implementations

- [A2UI messages](https://a2ui.org/concepts/messages/) and [catalogs](https://a2ui.org/)
- [AG-UI interrupts](https://docs.ag-ui.com/concepts/interrupts) and [tool calls](https://docs.ag-ui.com/spec/1.0/events/tool-calls)
- [Kokonut UI tool approval](https://kokonutui.com/docs/ai/ai-tool-approval) and [slot picker](https://github.com/kokonut-labs/kokonutui/blob/1c6d951ab51a1404ce5fc2d5aacc557eec13a5f6/components/kokonutui/slot-picker.tsx)

## Resolve references from a plugin

A command can supply a lookup alongside its field hints. For example, a booking can declare the following metadata through `withInteraction`.

```ts
{
  action: "book",
  lookup: {
    field: "space", command: "show", argument: "id",
    name: "space.name", detail: "space.place", form: "screening", editable: true
  },
  fields: { space: { control: "text" }, answers: { control: "form" } }
}
```

The client re-reads the installed descriptor, checks access, and accepts only a read command on the same app with a single string input and no confirmation. Lookup paths traverse up to four own properties. The client ignores stale responses and validates any questionnaire before rendering it. The plugin checks the answers against its authoritative form on submit. File data stays in the device command path.

During an active turn, subscribe to `CUSTOM` events named `pol.card` for local card changes. A bounded per-conversation queue contributes filtered observations to the next accepted `start` or `say`. These observations carry no authority. Selection, editing, dismissal and resumption do not trigger model calls. A new session or a reload discards unsent observations. Durable execution receipts and outstanding connector claims are recovered separately.
