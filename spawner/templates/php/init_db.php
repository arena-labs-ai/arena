<?php
declare(strict_types=1);

$dbPath = getenv('DB_PATH') ?: '/data/app.db';
@mkdir(dirname($dbPath), 0755, true);

$pdo = new PDO('sqlite:' . $dbPath, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$pdo->exec('PRAGMA journal_mode=WAL');

// Base users table — every lab has auth, so this lives in the skeleton.
$pdo->exec("
    CREATE TABLE IF NOT EXISTS users (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT    UNIQUE NOT NULL,
        password TEXT    NOT NULL,
        role     TEXT    NOT NULL DEFAULT 'user'
    )
");

// Run every *.sql file in src/<subdir> in sorted (deterministic) order. Each
// feature owns one file per dir (e.g. src/schema/orders.sql); `_base.sql` sorts
// first so the skeleton's base tables/seed land before feature ones. Empty
// files are skipped so an unscaffolded template still boots.
function apply_sql_dir(PDO $pdo, string $dir): void {
    foreach (glob($dir . '/*.sql') ?: [] as $sqlFile) {
        $script = file_get_contents($sqlFile);
        if ($script !== false && trim($script) !== '') {
            $pdo->exec($script);
        }
    }
}

// Feature tables: each feature owns src/schema/<feature>.sql.
apply_sql_dir($pdo, __DIR__ . '/src/schema');

// User seed is written by the skeleton stage (it needs PHP's password_hash(),
// so it stays a single-writer step here that runs before feature seeds).
// --- AGENT (skeleton): seed users below ---
// Use: password_hash("plaintext", PASSWORD_BCRYPT)
// Example:
// $stmt = $pdo->prepare("INSERT OR IGNORE INTO users (username, password, role) VALUES (?, ?, ?)");
// $stmt->execute(["admin@example.com", password_hash("Admin123!", PASSWORD_BCRYPT), "admin"]);

// Feature seed data: each feature owns src/seed/<feature>.sql.
apply_sql_dir($pdo, __DIR__ . '/src/seed');

echo "Database initialized.\n";
