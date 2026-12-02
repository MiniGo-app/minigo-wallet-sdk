import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const adapterSource = `
import { TransactionBuilder, Account, Operation, Asset, Memo, Networks, Keypair } from "@stellar/stellar-base";
import * as freighter from "@stellar/freighter-api";

export const TESTNET_PASSPHRASE = Networks.TESTNET;
export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";

export { Keypair, TransactionBuilder, Account, Operation, Asset, Memo, Networks };

export async function requestFreighterAccess() {
  if (typeof window !== "undefined" && window.mini && window.mini.requestAccess) {
    return window.mini.requestAccess();
  }
  return freighter.requestAccess();
}

export async function getFreighterAddress() {
  if (typeof window !== "undefined" && window.mini && window.mini.getAddress) {
    return window.mini.getAddress({ prompt: false });
  }
  return freighter.getAddress();
}

export async function signAndSubmitPayment({ source, to, amount, memo, networkPassphrase = TESTNET_PASSPHRASE }) {
  // If in MiniGo, use native requestPayment fast path
  if (typeof window !== "undefined" && window.mini && window.mini.requestPayment) {
    const res = await window.mini.requestPayment({ to, amount: String(amount), asset: "XLM", memo });
    if (res.error) throw new Error(res.error.message || "Payment declined");
    return { hash: res.hash };
  }

  // Otherwise, build transaction, sign with Freighter, submit to Horizon
  const accRes = await fetch(\`\${HORIZON_TESTNET}/accounts/\${source}\`);
  if (!accRes.ok) throw new Error("Source account not found on Stellar Testnet. Please fund with Friendbot.");
  const accData = await accRes.json();
  const sequence = accData.sequence;

  const account = new Account(source, sequence);
  const txBuilder = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase
  }).addOperation(
    Operation.payment({
      destination: to,
      asset: Asset.native(),
      amount: String(amount)
    })
  );

  if (memo) {
    txBuilder.addMemo(Memo.text(String(memo).slice(0, 28)));
  }

  txBuilder.setTimeout(300);
  const tx = txBuilder.build();
  const txXdr = tx.toXDR();

  const signRes = await freighter.signTransaction(txXdr, {
    networkPassphrase
  });
  const signedXdr = typeof signRes === "string" ? signRes : (signRes.signedTxXdr || signRes.xdr);

  const submitRes = await fetch(\`\${HORIZON_TESTNET}/transactions\`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: \`tx=\${encodeURIComponent(signedXdr)}\`
  });
  const submitData = await submitRes.json();
  if (!submitRes.ok || submitData.successful === false) {
    throw new Error(submitData.detail || "Transaction submission failed on Horizon");
  }
  return { hash: submitData.hash };
}

export async function sendVaultPayout({ vaultSecret, to, amount, memo = "MINIGO-PAYOUT" }) {
  const kp = Keypair.fromSecret(vaultSecret);
  const vaultPub = kp.publicKey();

  const accRes = await fetch(\`\${HORIZON_TESTNET}/accounts/\${vaultPub}\`);
  if (!accRes.ok) throw new Error("Vault account not found on Horizon Testnet");
  const accData = await accRes.json();
  const sequence = accData.sequence;

  const account = new Account(vaultPub, sequence);
  const txBuilder = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: TESTNET_PASSPHRASE
  }).addOperation(
    Operation.payment({
      destination: to,
      asset: Asset.native(),
      amount: String(Number(amount).toFixed(7))
    })
  );

  if (memo) {
    txBuilder.addMemo(Memo.text(String(memo).slice(0, 28)));
  }

  txBuilder.setTimeout(120);
  const tx = txBuilder.build();
  tx.sign(kp);

  const signedXdr = tx.toXDR();
  const submitRes = await fetch(\`\${HORIZON_TESTNET}/transactions\`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: \`tx=\${encodeURIComponent(signedXdr)}\`
  });

  const submitData = await submitRes.json();
  if (!submitRes.ok || submitData.successful === false) {
    const detail = submitData.extras?.result_codes?.transaction || submitData.detail || "Payout failed";
    throw new Error(\`Vault payout error: \${detail}\`);
  }

  return { hash: submitData.hash };
}
`;

await build({
  stdin: {
    contents: adapterSource,
    resolveDir: root,
    sourcefile: "stellar-adapter.ts"
  },
  bundle: true,
  minify: true,
  format: "iife",
  globalName: "StellarAdapter",
  outfile: join(root, "dist/stellar-adapter.min.js")
});

console.log("Successfully compiled dist/stellar-adapter.min.js with sendVaultPayout!");
