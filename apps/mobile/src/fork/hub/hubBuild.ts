export interface HubBuild {
  readonly url: string;
  readonly scheme: string;
  readonly name: string;
}

const saved: { build: HubBuild | null } = { build: null };

/** Runs once, before the app loads. This file has no Expo import, so upstream tests can load it. */
export const saveHubBuild = (build: HubBuild | null) => {
  saved.build = build;
};

/** The hub that this build belongs to, or null in a build without the fork identity. */
export const hubBuild = () => saved.build;
