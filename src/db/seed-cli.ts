import { openDatabase } from "./database.js";
import { seedDatabase } from "./seed.js";

const databasePath = process.env.DATABASE_PATH ?? "./data/coverme.db";
const db = openDatabase(databasePath);
seedDatabase(db);

const workerCount = db.prepare("SELECT COUNT(*) AS count FROM workers").get() as { count: number };
const shiftCount = db.prepare("SELECT COUNT(*) AS count FROM shifts").get() as { count: number };
console.log(
  `Seeded ${databasePath}: ${workerCount.count} workers, ${shiftCount.count} shifts (fictional demo data).`,
);
db.close();
