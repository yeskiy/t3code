/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkHubStatus, ForkHubUpdateInput } from "@t3tools/contracts/forkHub";
import { useState } from "react";

import { SecretInput } from "~/components/settings/SecretInput";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { hubErrorText, hubSaveInput, hubStatusText } from "./forkHub.logic";
import { ForkHubPairDialog } from "./ForkHubPairDialog";
import { forkHubForget, forkHubStatus, forkHubUpdate } from "./forkHubRpc";
import { useForkHubPairing } from "./useForkHubPairing";

export function ForkHubSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return useEnvironmentScope(environmentId, AuthAccessWriteScope) ? (
    <ForkHubSettings environmentId={environmentId} />
  ) : null;
}

function ForkHubSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useEnvironmentQuery(forkHubStatus({ environmentId, input: {} }));
  const update = useAtomCommand(forkHubUpdate, { reportFailure: false });
  const forget = useAtomCommand(forkHubForget, { reportFailure: false });
  const { pairing, nowMs, create, close } = useForkHubPairing(environmentId);
  const settle = async (running: ReturnType<typeof update>) => {
    const result = await running;
    return result._tag === "Success" || isAtomCommandInterrupted(result)
      ? null
      : hubErrorText(squashAtomCommandFailure(result));
  };
  return (
    <>
      <ForkHubView
        status={status.data}
        failed={status.error !== null}
        onUpdate={(input) => settle(update({ environmentId, input }))}
        onForget={() => settle(forget({ environmentId, input: {} }))}
        onAddPhone={() => void create()}
      />
      <ForkHubPairDialog
        pairing={pairing}
        nowMs={nowMs}
        onCreate={() => void create()}
        onClose={close}
      />
    </>
  );
}

/** Each action gives null, or the text of the error. */
export function ForkHubView({
  status,
  failed,
  onUpdate,
  onForget,
  onAddPhone,
}: {
  readonly status: ForkHubStatus | null;
  readonly failed: boolean;
  readonly onUpdate: (input: ForkHubUpdateInput) => Promise<string | null>;
  readonly onForget: () => Promise<string | null>;
  readonly onAddPhone: () => void;
}) {
  return (
    <SettingsSection
      id="fork-hub"
      title="Hub"
      description="Reach this PC from your phone, on any network, through a hub that you run"
    >
      {status === null ? (
        <SettingsRow
          title={failed ? "Could not load the hub settings" : "Loading the hub settings"}
          description={
            failed ? "Check the connection to this PC, then open this page again" : undefined
          }
        />
      ) : (
        <HubRows status={status} onUpdate={onUpdate} onForget={onForget} onAddPhone={onAddPhone} />
      )}
    </SettingsSection>
  );
}

const ErrorText = ({ children }: { readonly children: string | null }) =>
  children === null ? null : (
    <span role="alert" className="block text-destructive">
      {children}
    </span>
  );

function HubRows({
  status,
  onUpdate,
  onForget,
  onAddPhone,
}: {
  readonly status: ForkHubStatus;
  readonly onUpdate: (input: ForkHubUpdateInput) => Promise<string | null>;
  readonly onForget: () => Promise<string | null>;
  readonly onAddPhone: () => void;
}) {
  const [address, setAddress] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const shownAddress = address ?? status.hubUrl;
  const changed = shownAddress !== status.hubUrl || secret !== "";

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    const error = await action();
    setBusy(false);
    return error;
  };
  const save = async () => {
    const input = hubSaveInput({ address: shownAddress, secret }, status);
    const error = typeof input === "string" ? input : await run(() => onUpdate(input));
    setSaveError(error);
    if (error !== null) return;
    setAddress(null);
    setSecret("");
  };
  const connected = status.phase === "connected";

  return (
    <>
      <SettingsRow
        title="Connect to the hub"
        description={
          status.problem === null ? (
            hubStatusText(status)
          ) : (
            <span className="text-destructive">{hubStatusText(status)}</span>
          )
        }
        status={switchError === null ? undefined : <ErrorText>{switchError}</ErrorText>}
        control={
          <Switch
            aria-label="Connect to the hub"
            checked={status.enabled}
            disabled={busy || !status.hasSecret}
            onCheckedChange={(enabled) =>
              void run(() => onUpdate({ hubUrl: status.hubUrl, enabled })).then(setSwitchError)
            }
          />
        }
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !busy) void save();
        }}
      >
        <SettingsRow
          title="Hub address"
          description="The web address of your hub"
          control={
            <div className="w-full sm:w-80">
              <Input
                aria-label="Hub address"
                dir="ltr"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://hub.example.com"
                value={shownAddress}
                disabled={busy}
                onChange={(event) => setAddress(event.currentTarget.value)}
              />
            </div>
          }
        />
        <SettingsRow
          title="PC secret"
          description="The hub makes one secret for each PC. After you save it, nobody can read it here"
          status={saveError === null ? undefined : <ErrorText>{saveError}</ErrorText>}
          control={
            <div className="flex w-full items-center gap-2 sm:w-80">
              <SecretInput
                aria-label="PC secret"
                configured={status.hasSecret}
                placeholder="Paste the secret"
                value={secret}
                disabled={busy}
                onChange={(event) => setSecret(event.currentTarget.value)}
              />
              <Button type="submit" size="sm" disabled={busy || !changed}>
                Save
              </Button>
            </div>
          }
        />
      </form>
      <SettingsRow
        title="Phones"
        description={
          connected
            ? "Scan a code with the app on your phone. Added phones are under Clients"
            : "You can add a phone when this PC is connected to the hub"
        }
        control={
          <Button size="sm" variant="outline" disabled={!connected} onClick={onAddPhone}>
            Add phone
          </Button>
        }
      />
      {status.hasSecret || status.hubUrl !== "" ? <ForgetRow onForget={onForget} /> : null}
    </>
  );
}

function ForgetRow({ onForget }: { readonly onForget: () => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const forget = async () => {
    setBusy(true);
    const failure = await onForget();
    setBusy(false);
    setError(failure);
    if (failure === null) setOpen(false);
  };
  return (
    <SettingsRow
      title="Forget this hub"
      description="Removes the address and the secret from this PC"
      control={
        <Button size="sm" variant="destructive-outline" onClick={() => setOpen(true)}>
          Forget
        </Button>
      }
    >
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Forget this hub?</AlertDialogTitle>
            <AlertDialogDescription>
              Your phones can no longer reach this PC through the hub. To use the hub again, you
              need its address and the secret of this PC
            </AlertDialogDescription>
            <ErrorText>{error}</ErrorText>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void forget()}>
              Forget
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsRow>
  );
}
