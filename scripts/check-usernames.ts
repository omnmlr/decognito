import { DatabaseSync } from "node:sqlite";
import { incompatibleActiveUsernames } from "../server/db.ts";

const path = process.argv[2];
if (!path) throw new Error("Pass the path to an existing Decognito database.");
const db = new DatabaseSync(path, { readOnly: true });
try {
  let count = 0;
  for (const username of incompatibleActiveUsernames(db)) {
    console.log(JSON.stringify(username));
    count++;
  }
  console.log(`${count} incompatible active identities`);
  process.exitCode = count ? 1 : 0;
} finally {
  db.close();
}
