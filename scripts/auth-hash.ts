/**
 * `npm run auth:hash`: asks for the password without showing it and prints only its scrypt hash, the value of
 * VOID_AUTH_PASSWORD_HASH. With the password on standard input (a pipe), reads the first line instead.
 */
import { hashPassword, maxPasswordLength, minPasswordLength } from "../src/web/auth.js";

/** One line typed with nothing echoed. */
function hidden(prompt: string): Promise<string> {
  const input = process.stdin;
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.setEncoding("utf8");
  input.resume();
  return new Promise((resolve) => {
    let typed = "";
    const read = (chunk: string) => {
      for (const key of chunk) {
        if (key === "\u0003") { input.setRawMode(false); process.stderr.write("\n"); process.exit(130); }
        if (key === "\r" || key === "\n") {
          input.off("data", read);
          input.setRawMode(false);
          input.pause();
          process.stderr.write("\n");
          resolve(typed);
          return;
        }
        if (key === "\u007f" || key === "\b") typed = Array.from(typed).slice(0, -1).join("");
        else if (key >= " ") typed += key;
      }
    };
    input.on("data", read);
  });
}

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
