const native = { map: (url: string) => url };

/** Sets the change for media addresses that a native player opens. The map also gets `ws` URLs. */
export function setForkHubNativeUrl(map: (url: string) => string): void {
  native.map = map;
}

export const forkHubNativeUrl = (url: string): string => native.map(url);
