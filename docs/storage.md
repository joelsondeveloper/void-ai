# Armazenamento

Todos os dados do VOID (conversas, memória, checkpoints de execução, cofre de pesquisa, uso, cotas, componentes gerados) passam pela mesma interface assíncrona (`src/storage/database.ts`), com duas implementações:

| Ambiente | Banco | Como é escolhido |
| --- | --- | --- |
| Local | SQLite (`node:sqlite`), um arquivo em `.data/` | `DATABASE_URL` ausente |
| Produção | Postgres (Neon) | `DATABASE_URL` presente |

## Driver

O Postgres é acessado com `pg` (node-postgres) por TCP, com um pool pequeno, e `attachDatabasePool` (`@vercel/functions`) na Vercel. É o que a [Vercel](https://vercel.com/kb/guide/efficiently-manage-database-connection-pools-with-fluid-compute) e a [Neon](https://neon.com/docs/guides/vercel-connection-methods) recomendam no Fluid compute, com a URL **com pooler** da Neon, e é o mesmo driver que o CI testa contra um Postgres comum. O `@neondatabase/serverless` exigiria um proxy WebSocket para falar com qualquer banco que não fosse a Neon.

## Migrações

Os arquivos SQL ficam em `migrations/postgres/` (`NNN_nome.sql`). O runner aplica os que faltam, em ordem, numa única transação sob um lock: rodar de novo, ou em duas instâncias ao mesmo tempo, não muda nada.

```
npm run db:migrate
```

No SQLite não há esse passo: cada store cria e atualiza as próprias tabelas ao abrir. Uma mudança de esquema precisa entrar nos dois lugares, e os testes de contrato rodam a mesma suíte nos dois bancos.

## Concorrência

Em produção várias instâncias rodam ao mesmo tempo. Memória, cofre, cotas pagas, reservas de voz e versões de componentes leem e gravam dentro de `Database.transaction(lock, …)`: no Postgres, uma transação com advisory lock; no SQLite, a trava de escrita do arquivo. A posse de uma execução é um lease de 60 s renovado a cada 15 s (no SQLite continua sendo o processo dono): se a instância morrer, outra pode recuperar a execução.

## Diferenças entre os dois bancos

- **Busca na memória.** SQLite usa FTS5 (ou, onde o SQLite não o tem, comparação de palavras). Postgres usa busca textual em português com `unaccent` (radicais) somada a prefixos de palavra, e `ILIKE` sem acentos se a busca textual falhar. O Postgres pode devolver um registro a mais quando só o radical coincide, e a ordem por relevância (`ts_rank`) pode diferir da do FTS5 (`bm25`).
- **Caractere NUL.** O Postgres não aceita `\0` em texto; ele é removido antes de gravar.

## Testes

`npm test` roda tudo em SQLite. Com `DATABASE_URL_TEST` apontando para um Postgres descartável, os testes de contrato (`tests/StorageContract.test.ts`) e os de memória (`tests/MemoryStore.test.ts`) rodam também nele, cada um num esquema próprio apagado no fim. O CI sobe um Postgres para isso. `VOID_EVAL_DATABASE_URL` faz o `eval:orchestrator` rodar os cenários em Postgres.
