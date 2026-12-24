/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { ForkAgentDraft, ForkAgentLimit } from "@t3tools/contracts/forkDelegationAgent";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import {
  EMPTY_FORK_AGENT_DRAFT,
  FORK_AGENT_ROLES,
  FORK_AGENT_TEXT_MAX_BYTES,
  formatForkAgentTextSize,
  validateForkAgentDraft,
} from "./delegationAgents.logic";

export interface ForkAgentInstanceOption {
  readonly instanceId: string;
  readonly displayName: string;
  readonly driver: ProviderDriverKind;
}

const LIMIT_OPTIONS: ReadonlyArray<{
  readonly limit: ForkAgentLimit;
  readonly label: string;
  readonly detail: string;
}> = [
  { limit: "read-only", label: "Read-only", detail: "Do not create, edit, or delete files" },
  { limit: "no-delegation", label: "Cannot delegate", detail: "Do the work without subagents" },
];

const CALLER_PROVIDER = "__caller__";

const toggle = <T,>(list: ReadonlyArray<T>, item: T, on: boolean): ReadonlyArray<T> =>
  on ? (list.includes(item) ? list : [...list, item]) : list.filter((entry) => entry !== item);

function Field(props: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly hint?: string | undefined;
  readonly problem?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={props.htmlFor}>{props.label}</Label>
      {props.children}
      {props.problem !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {props.problem}
        </p>
      ) : props.hint !== undefined ? (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      ) : null}
    </div>
  );
}

/** Edits one agent file. `initial` null means a new agent. */
export function ForkAgentEditorDialog({
  open,
  initial,
  takenNames,
  roleOwners,
  instances,
  saving,
  error,
  onOpenChange,
  onSave,
  onDelete,
}: {
  readonly open: boolean;
  readonly initial: ForkAgentDraft | null;
  readonly takenNames: ReadonlyArray<string>;
  readonly roleOwners: ReadonlyMap<string, string>;
  readonly instances: ReadonlyArray<ForkAgentInstanceOption>;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (draft: ForkAgentDraft) => void;
  readonly onDelete?: (() => void) | undefined;
}) {
  const ids = useId();
  const [draft, setDraft] = useState<ForkAgentDraft>(initial ?? EMPTY_FORK_AGENT_DRAFT);
  const [skillDraft, setSkillDraft] = useState("");
  const [touched, setTouched] = useState(false);
  const problems = validateForkAgentDraft(draft, { takenNames });
  const shownProblems = touched ? problems : {};
  const update = (patch: Partial<ForkAgentDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const drivers = [
    ...new Set([
      ...instances.map((instance) => instance.driver as string),
      ...draft.defaults.map((preset) => preset.driver),
    ]),
  ].filter((driver) => driver !== "");
  const unknownProvider =
    draft.provider !== undefined &&
    !instances.some((instance) => instance.instanceId === draft.provider);
  const bodyBytes = new TextEncoder().encode(draft.body).length;
  const addSkill = () => {
    const skill = skillDraft.trim();
    if (skill === "") return;
    update({ skills: toggle(draft.skills, skill, true) });
    setSkillDraft("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-h-[90dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{initial === null ? "New agent" : `Edit ${initial.name}`}</DialogTitle>
          <DialogDescription>
            T3 saves the agent as a Markdown file in the agents folder of the server
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={`${ids}-form`}
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              setTouched(true);
              if (Object.keys(problems).length === 0) onSave(draft);
            }}
          >
            <div className="grid gap-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
              <Field
                label="Name"
                htmlFor={`${ids}-name`}
                hint="The value of delegate_task.agent and the file name"
                problem={shownProblems.name}
              >
                <Input
                  id={`${ids}-name`}
                  value={draft.name}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={shownProblems.name !== undefined || undefined}
                  onChange={(event) => update({ name: event.target.value.trim() })}
                />
              </Field>
              <Field
                label="Description"
                htmlFor={`${ids}-description`}
                hint="Shown to the orchestrator in its list of agents"
                problem={shownProblems.description}
              >
                <Textarea
                  id={`${ids}-description`}
                  rows={2}
                  value={draft.description}
                  onChange={(event) => update({ description: event.target.value })}
                />
              </Field>
            </div>

            <fieldset className="grid gap-2">
              <legend className="mb-1.5 text-sm font-medium">Roles</legend>
              <p className="-mt-1 text-xs text-muted-foreground">
                A delegate_task with this role and no agent uses this agent
              </p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                {FORK_AGENT_ROLES.map((role) => {
                  const owner = roleOwners.get(role);
                  return (
                    <label
                      key={role}
                      className="flex items-start gap-2 text-sm has-data-disabled:text-muted-foreground"
                    >
                      <Checkbox
                        className="mt-0.5"
                        checked={draft.roles.includes(role)}
                        disabled={owner !== undefined}
                        onCheckedChange={(checked) =>
                          update({ roles: toggle(draft.roles, role, checked) })
                        }
                      />
                      <span className="min-w-0">
                        {role}
                        {owner !== undefined ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            Used by {owner}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Provider instance"
                hint="Used when the caller names no provider or driver"
              >
                <Select
                  value={draft.provider ?? CALLER_PROVIDER}
                  onValueChange={(next) =>
                    setDraft(({ provider: _omit, ...rest }) =>
                      next === CALLER_PROVIDER || next === null
                        ? rest
                        : { ...rest, provider: next },
                    )
                  }
                >
                  <SelectTrigger size="sm" aria-label="Provider instance">
                    <SelectValue>
                      {draft.provider === undefined
                        ? "Chosen by the caller"
                        : (instances.find((instance) => instance.instanceId === draft.provider)
                            ?.displayName ?? `${draft.provider} (not found)`)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value={CALLER_PROVIDER}>
                      Chosen by the caller
                    </SelectItem>
                    {instances.map((instance) => (
                      <SelectItem
                        hideIndicator
                        key={instance.instanceId}
                        value={instance.instanceId}
                      >
                        {instance.displayName}
                        <span className="ms-2 font-mono text-2xs text-muted-foreground">
                          {instance.instanceId}
                        </span>
                      </SelectItem>
                    ))}
                    {unknownProvider && draft.provider !== undefined ? (
                      <SelectItem hideIndicator value={draft.provider}>
                        {draft.provider} (not found)
                      </SelectItem>
                    ) : null}
                  </SelectPopup>
                </Select>
              </Field>
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 text-sm font-medium">Limits</legend>
                {LIMIT_OPTIONS.map((option) => (
                  <label key={option.limit} className="flex items-start gap-2 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={draft.limits.includes(option.limit)}
                      onCheckedChange={(checked) =>
                        update({ limits: toggle(draft.limits, option.limit, checked) })
                      }
                    />
                    <span>
                      {option.label}
                      <span className="block text-xs text-muted-foreground">{option.detail}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>

            <Field
              label="Model defaults"
              hint="Used when the task names no model. One row for each driver"
              problem={shownProblems.defaults}
            >
              <div className="grid gap-2">
                {draft.defaults.map((preset, index) => (
                  <div
                    // oxlint-disable-next-line react/no-array-index-key -- rows have no other stable key while the driver is edited
                    key={index}
                    className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,7rem)_auto] items-center gap-2"
                  >
                    <Select
                      value={preset.driver}
                      onValueChange={(next) =>
                        update({
                          defaults: draft.defaults.map((entry, at) =>
                            at === index ? { ...entry, driver: next ?? "" } : entry,
                          ),
                        })
                      }
                    >
                      <SelectTrigger size="sm" aria-label={`Driver ${index + 1}`}>
                        <SelectValue>
                          {preset.driver === ""
                            ? "Driver"
                            : (PROVIDER_DISPLAY_NAMES[preset.driver as ProviderDriverKind] ??
                              preset.driver)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {drivers.map((driver) => (
                          <SelectItem hideIndicator key={driver} value={driver}>
                            {PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? driver}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <Input
                      size="sm"
                      aria-label={`Model ${index + 1}`}
                      placeholder="Provider default model"
                      spellCheck={false}
                      value={preset.model ?? ""}
                      onChange={(event) =>
                        update({
                          defaults: draft.defaults.map((entry, at) => {
                            if (at !== index) return entry;
                            const { model: _omit, ...rest } = entry;
                            return event.target.value.trim() === ""
                              ? rest
                              : { ...rest, model: event.target.value.trim() };
                          }),
                        })
                      }
                    />
                    <Input
                      size="sm"
                      aria-label={`Effort ${index + 1}`}
                      placeholder="Effort"
                      spellCheck={false}
                      value={preset.effort ?? ""}
                      onChange={(event) =>
                        update({
                          defaults: draft.defaults.map((entry, at) => {
                            if (at !== index) return entry;
                            const { effort: _omit, ...rest } = entry;
                            return event.target.value.trim() === ""
                              ? rest
                              : { ...rest, effort: event.target.value.trim() };
                          }),
                        })
                      }
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={`Remove model default ${index + 1}`}
                      onClick={() =>
                        update({ defaults: draft.defaults.filter((_, at) => at !== index) })
                      }
                    >
                      <XIcon />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => update({ defaults: [...draft.defaults, { driver: "" }] })}
                >
                  <PlusIcon aria-hidden />
                  Add model default
                </Button>
              </div>
            </Field>

            <Field
              label="Skills"
              htmlFor={`${ids}-skill`}
              hint="T3 adds each skill text after the instructions, in this order"
              problem={shownProblems.skills}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                {draft.skills.map((skill) => (
                  <Badge key={skill} variant="secondary" size="lg">
                    {skill}
                    <button
                      type="button"
                      aria-label={`Remove skill ${skill}`}
                      className="inline-flex size-4 items-center justify-center rounded-sm hover:bg-foreground/10"
                      onClick={() => update({ skills: toggle(draft.skills, skill, false) })}
                    >
                      <XIcon className="size-3" />
                    </button>
                  </Badge>
                ))}
                <Input
                  id={`${ids}-skill`}
                  size="sm"
                  className="w-48"
                  placeholder="Add a skill name"
                  spellCheck={false}
                  value={skillDraft}
                  onChange={(event) => setSkillDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    addSkill();
                  }}
                  onBlur={addSkill}
                />
              </div>
            </Field>

            <Field
              label="Instructions"
              htmlFor={`${ids}-body`}
              hint={`Markdown. ${formatForkAgentTextSize(bodyBytes)} of ${formatForkAgentTextSize(FORK_AGENT_TEXT_MAX_BYTES)}, skills included at run time`}
              problem={shownProblems.body}
            >
              <Textarea
                id={`${ids}-body`}
                rows={14}
                spellCheck={false}
                value={draft.body}
                aria-invalid={shownProblems.body !== undefined || undefined}
                onChange={(event) => update({ body: event.target.value })}
              />
            </Field>
          </form>
        </DialogPanel>
        <DialogFooter className="items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2">
            {onDelete !== undefined ? (
              <Button type="button" variant="destructive-outline" size="sm" onClick={onDelete}>
                Delete
              </Button>
            ) : null}
            {error !== null ? (
              <p role="alert" className="min-w-0 text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 gap-2">
            <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" form={`${ids}-form`} disabled={saving}>
              {saving ? "Saving" : initial === null ? "Create agent" : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
