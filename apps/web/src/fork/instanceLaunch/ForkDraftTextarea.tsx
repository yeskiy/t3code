import { type ComponentProps, useState } from "react";

import { Textarea } from "~/components/ui/textarea";

/** A multi-line field that saves once, when it loses focus. Enter starts a new line. */
export function ForkDraftTextarea({
  value,
  onCommit,
  ...props
}: Omit<ComponentProps<typeof Textarea>, "value" | "defaultValue" | "onChange" | "onBlur"> & {
  readonly value: string;
  readonly onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Textarea
      {...props}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        setDraft(null);
        if (draft !== null && draft !== value) onCommit(draft);
      }}
    />
  );
}
