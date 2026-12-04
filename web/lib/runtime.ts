// Settings the deployment decides when the container starts. The web build
// is a static export, so they cannot be compiled in: web/entrypoint.sh writes
// /__runtime.json next to the pages.

export interface RuntimeConfig {
  // Whether a mail may load images from other servers. Off unless the
  // operator sets REMOTE_IMAGES: a remote image tells the sender that the
  // mail was opened, and from where.
  remote_images: boolean
}

let pending: Promise<RuntimeConfig> | null = null

// Resolves once per page load. A missing file (a build served without the
// container) or a failed read leaves every setting off, which is the safe
// side of each.
export function runtimeConfig(): Promise<RuntimeConfig> {
  if (!pending) {
    pending = fetch("/__runtime.json", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : {}))
      .catch(() => ({}))
      .then((value: Partial<RuntimeConfig> | null) => ({
        remote_images: value?.remote_images === true,
      }))
  }
  return pending
}
