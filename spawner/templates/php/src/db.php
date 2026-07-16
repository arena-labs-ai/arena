<?php
declare(strict_types=1);

$dbPath = getenv('DB_PATH') ?: '/data/app.db';
@mkdir(dirname($dbPath), 0755, true);

$pdo = new PDO('sqlite:' . $dbPath, null, null, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
]);
// WAL lets readers and a single writer run concurrently; busy_timeout makes a
// contended statement wait-and-retry instead of failing instantly with
// "database is locked" (SQLITE_BUSY). Both matter because the lab is served by
// a multi-worker php -S (see Dockerfile) and validated by concurrent judges.
$pdo->exec('PRAGMA journal_mode=WAL');
$pdo->exec('PRAGMA busy_timeout=5000');

function db_fetchone(string $sql, array $params = []): array|false {
    global $pdo;
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetch();
}

function db_fetchall(string $sql, array $params = []): array {
    global $pdo;
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetchAll();
}

function db_execute(string $sql, array $params = []): void {
    global $pdo;
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
}
