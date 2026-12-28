/**
 * Deterministic safeStorage-shaped backend for tests only.
 *
 * This is deliberately NOT encryption and must never be used by production code.
 * The real OS backends live in lib/os-dpapi.mjs and Electron safeStorage; their
 * platform-specific behavior is covered separately.  Suites that exercise the
 * workbench/store state machine inject this backend so the same assertions run
 * on headless Linux, macOS and Windows without depending on a desktop keyring.
 */
export const TEST_SAFE_STORAGE = Object.freeze({
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from('ENC:' + String(plain), 'utf8'),
  decryptString: (buf) => {
    const text = Buffer.from(buf).toString('utf8')
    if (!text.startsWith('ENC:')) throw new Error('not a test ciphertext')
    return text.slice(4)
  },
})

/** Options passed as distillStoreOpts by the workbench/API logic suites. */
export const TEST_WORKBENCH_STORE_OPTS = Object.freeze({ safeStorage: TEST_SAFE_STORAGE })
