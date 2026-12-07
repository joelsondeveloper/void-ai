/**
 * `npm run auth:hash`: asks for the password without showing it and prints only its scrypt hash, the value of
 * VOID_AUTH_PASSWORD_HASH. With the password on standard input (a pipe), reads the first line instead.
 */
import { hashPassword, maxPasswordLength, minPasswordLength } from "../src/web/auth.js";
import { hidden } from "./support/prompt.js";

async function piped(): Promise<string> {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  return text.split(/\r?\n/)[0] ?? "";
}

function stop(message: string): never {
  process.stderr.write(message + "\n");
  process.exit(1);
}

const typed = process.stdin.isTTY;
const password = typed ? await hidden("Senha: ") : await piped();
if (password.length < minPasswordLength) stop(`A senha precisa de pelo menos ${minPasswordLength} caracteres.`);
if (password.length > maxPasswordLength) stop(`A senha passa de ${maxPasswordLength} caracteres.`);
if (typed && await hidden("Repita a senha: ") !== password) stop("As senhas não são iguais.");
if (typed) process.stderr.write("Valor de VOID_AUTH_PASSWORD_HASH:\n");
process.stdout.write(await hashPassword(password) + "\n");
