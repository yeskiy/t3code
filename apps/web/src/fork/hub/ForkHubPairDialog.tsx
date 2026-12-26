/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { formatExpiresInLabel } from "@t3tools/client-runtime/relative-time";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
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
import { QRCodeSvg } from "~/components/ui/qr-code";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { HubPairingCode } from "./forkHub.logic";
import type { ForkHubPairing } from "./useForkHubPairing";

export function ForkHubPairDialog({
  pairing,
  nowMs,
  onCreate,
  onClose,
}: {
  readonly pairing: ForkHubPairing;
  readonly nowMs: number;
  readonly onCreate: () => void;
  readonly onClose: () => void;
}) {
  const added = pairing.kind === "added";
  return (
    <Dialog open={pairing.kind !== "closed"} onOpenChange={(open) => open || onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{added ? "Phone added" : "Add phone"}</DialogTitle>
          <DialogDescription>
            {added
              ? "The phone can now open T3 Code on this PC. You can remove its access under Clients"
              : "Open the app on your phone, then scan this code. The code works once and for one phone"}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col items-center gap-4" aria-live="polite">
            <PairingBody pairing={pairing} nowMs={nowMs} onCreate={onCreate} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant={added ? "default" : "outline"} />}>
            {added ? "Done" : "Close"}
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function PairingBody({
  pairing,
  nowMs,
  onCreate,
}: {
  readonly pairing: ForkHubPairing;
  readonly nowMs: number;
  readonly onCreate: () => void;
}) {
  switch (pairing.kind) {
    case "closed":
      return null;
    case "creating":
      return <Note>Creating a code</Note>;
    case "open":
      return <OpenCode key={pairing.code.id} code={pairing.code} nowMs={nowMs} />;
    case "added":
      return <CheckIcon aria-hidden className="size-10 text-success" />;
    case "expired":
      return (
        <Retry label="Create a new code" onClick={onCreate}>
          This code expired, so nobody can use it now
        </Retry>
      );
    case "ended":
      return (
        <Retry label="Create a new code" onClick={onCreate}>
          This code no longer works. If your phone did not connect, create a new code
        </Retry>
      );
    case "failed":
      return (
        <Retry label="Try again" onClick={onCreate}>
          {pairing.message}
        </Retry>
      );
  }
}

const Note = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-center text-sm text-muted-foreground">{children}</p>
);

const Retry = (props: {
  readonly children: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) => (
  <>
    <Note>{props.children}</Note>
    <Button onClick={props.onClick}>{props.label}</Button>
  </>
);

function OpenCode({ code, nowMs }: { readonly code: HubPairingCode; readonly nowMs: number }) {
  const [copyFailed, setCopyFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "pairing link",
      unavailableMessage: "The clipboard is not available.",
      failureMessage: "The link was not copied.",
    },
    onCopy: () => setCopyFailed(false),
    onError: () => setCopyFailed(true),
  });
  return (
    <>
      <div className="w-fit rounded-xl bg-white p-3">
        <QRCodeSvg
          value={code.url}
          size={220}
          level="M"
          marginSize={2}
          title="Pairing code. Scan it with your phone"
        />
      </div>
      <p className="text-sm tabular-nums text-foreground">
        {formatExpiresInLabel(new Date(code.expiresAtMs).toISOString(), nowMs)}
      </p>
      <div className="flex flex-col items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => copyToClipboard(code.url)}>
          {isCopied ? <CheckIcon aria-hidden /> : null}
          {isCopied ? "Copied" : "Copy link"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          {copyFailed
            ? "The link was not copied. Scan the code instead"
            : "If you cannot scan the code, copy the link and paste it in the app"}
        </p>
      </div>
    </>
  );
}
