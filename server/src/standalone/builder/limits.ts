const int = (name: string, dflt: number): number => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : dflt;
};

/** Every bound on a build; each is an env override so an operator can tighten them without a new image. */
export const LIMITS = {
  /** Files in a project, and bytes per file / in total (after archive extraction). */
  maxFiles: int("RTWEB_BUILDER_MAX_FILES", 500),
  maxFileBytes: int("RTWEB_BUILDER_MAX_FILE_BYTES", 1024 * 1024),
  maxProjectBytes: int("RTWEB_BUILDER_MAX_PROJECT_BYTES", 16 * 1024 * 1024),
  /** The request body (JSON, base64 archive included). */
  maxRequestBytes: int("RTWEB_BUILDER_MAX_REQUEST_BYTES", 24 * 1024 * 1024),
  /** The component; the runtime refuses more than 50 MB. */
  maxComponentBytes: int("RTWEB_BUILDER_MAX_COMPONENT_BYTES", 50 * 1024 * 1024),
  /** Wall clock for the whole build, and for one toolchain process. */
  buildSeconds: int("RTWEB_BUILDER_TIMEOUT_S", 280),
  /** Builds waiting behind the running one before new ones are refused with 503. */
  maxQueue: int("RTWEB_BUILDER_QUEUE", 4),
  /** Toolchain output kept per build (head and tail). */
  maxLogBytes: int("RTWEB_BUILDER_MAX_LOG_BYTES", 64 * 1024),
  /** Largest single file a toolchain process may write (ulimit -f, 512-byte blocks). */
  maxWriteBytes: int("RTWEB_BUILDER_MAX_WRITE_BYTES", 256 * 1024 * 1024),
} as const;
