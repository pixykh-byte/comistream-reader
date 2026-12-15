<?php

declare(strict_types=1);
require_once dirname(__DIR__) . '/lib/lib_book_cache.php';

/**
 * 裏で本を展開している間(排他ロック中)も、閲覧中のページ取得が待たされないことを確かめるルン。
 */
function expectReaderPageLock(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$root = sys_get_temp_dir() . '/comistream-page-lock-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
$cacheRoot = $root . '/cache';
$id = md5('book.cbz');
$ready = $root . '/ready';
$release = $root . '/release';
$holder = null;
try {
    // 空いていれば、待たない取り方でもロックが取れるルン。
    expectReaderPageLock(acquireReaderPageLock($cacheRoot, $id, false), 'Free lock was reported busy.');
    // 同じリクエスト内で取り直しても、取れたまま扱うルン。
    expectReaderPageLock(acquireReaderPageLock($cacheRoot, $id, false), 'Reacquiring an owned lock failed.');

    // 別プロセスが展開ワーカーと同じ排他ロックを持ち続けるルン。
    $otherId = md5('extracting.cbz');
    $script = 'require ' . var_export(dirname(__DIR__) . '/lib/lib_book_cache.php', true) . ';'
        . 'acquireReaderBookCacheLock(' . var_export($cacheRoot, true) . ',' . var_export($otherId, true) . ');'
        . 'touch(' . var_export($ready, true) . ');'
        . '$t=microtime(true); while(!file_exists(' . var_export($release, true) . ') && microtime(true)-$t<20) usleep(20000);';
    $holder = proc_open([PHP_BINARY, '-r', $script], [], $pipes);
    expectReaderPageLock(is_resource($holder), 'Cannot start lock holder.');
    $start = microtime(true);
    while (!file_exists($ready) && microtime(true) - $start < 10) usleep(20000);
    expectReaderPageLock(file_exists($ready), 'Lock holder did not start.');

    $start = microtime(true);
    $locked = acquireReaderPageLock($cacheRoot, $otherId, false);
    $elapsed = microtime(true) - $start;
    expectReaderPageLock($locked === false, 'Busy lock was reported free.');
    expectReaderPageLock($elapsed < 1.0, 'Page lock waited for the extraction: ' . round($elapsed, 2) . 's');

    // 展開が終われば、待つ取り方でも取れるルン。
    touch($release);
    proc_close($holder);
    $holder = null;
    expectReaderPageLock(acquireReaderPageLock($cacheRoot, $otherId, false), 'Released lock was still busy.');
    echo "reader_page_lock: ok\n";
} finally {
    if (is_resource($holder)) {
        touch($release);
        proc_close($holder);
    }
    removeReaderBookCacheTree($root);
}
