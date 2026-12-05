/** One line typed in the terminal with nothing echoed. The prompt goes to stderr, so stdout stays clean. */
export function hidden(prompt: string): Promise<string> {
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
