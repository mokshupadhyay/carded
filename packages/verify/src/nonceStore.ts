/** Single-use nonces. A nonce is spent the first time a proof bound to it is accepted. */
export interface NonceStore {
  /** Returns true if the nonce was unused and is now spent; false if it was already spent. */
  spend(nonce: string): boolean;
}

export class MemoryNonceStore implements NonceStore {
  private readonly spent = new Set<string>();
  spend(nonce: string): boolean {
    if (this.spent.has(nonce)) return false;
    this.spent.add(nonce);
    return true;
  }
}
