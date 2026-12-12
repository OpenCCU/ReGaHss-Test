/*
 * libforkcheck.so - LD_PRELOAD library that reports calls of the memory
 * allocator in the child processes ReGaHss creates with fork() (system.Exec(),
 * hm_startup, hm_deldev) before they execute their command.
 *
 * Only the thread calling fork() exists in the child process of a
 * multithreaded program: a lock another thread held at the time of the
 * fork() stays locked there forever. Until exec*(), the child process may
 * therefore only call async-signal-safe functions. glibc takes the locks of
 * its own malloc() around fork(), so a call of the allocator there mostly
 * works, but another allocator (e.g. the one of AddressSanitizer) blocks.
 * Calls of malloc() & co. in the child process are a reliable sign of
 * functions which are not async-signal-safe (opendir(), stdio, exit(), C++
 * strings, ...), independent of whether they block in a test run.
 *
 * The report file is given by FORKCHECK_FILE (removed from the environment
 * like LD_PRELOAD by liblinebuf.so, so that the commands executed by ReGaHss
 * are not checked). It is opened once when the library is loaded (closed on
 * exec*()), the child processes only write() to it: under qemu user mode an
 * open() in the child process may itself block on a lock of qemu held by
 * another thread at the time of the fork(). Lines written to it:
 *
 *   armed <pid>          the library was loaded into ReGaHss
 *   fork <pid>           a child process <pid> was created with fork()
 *   <function> <pid>     the child process <pid> called <function>() before
 *                        it executed its command (at most 10 per process)
 *
 * Only the allocator of glibc is checked: with another allocator preloaded
 * before this library (e.g. the ASan runtime) the calls are not seen.
 *
 *   gcc [-m32] -shared -fPIC -O2 -o libforkcheck.so forkcheck.c
 */
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stddef.h>
#include <stdlib.h>
#include <unistd.h>

extern void *__libc_malloc(size_t size);
extern void *__libc_calloc(size_t nmemb, size_t size);
extern void *__libc_realloc(void *ptr, size_t size);
extern void __libc_free(void *ptr);

static int report_fd = -1;
static volatile sig_atomic_t in_child;
static volatile sig_atomic_t reports;

/* appends "<word> <pid>\n" to the report file (async-signal-safe) */
static void report(const char *word)
{
  char line[64];
  char digits[16];
  size_t len = 0;
  size_t n = 0;
  unsigned long pid = (unsigned long)getpid();

  if (report_fd < 0)
    return;

  while (*word != '\0' && len < sizeof(line) - sizeof(digits) - 2)
    line[len++] = *word++;
  line[len++] = ' ';
  do {
    digits[n++] = (char)('0' + pid % 10);
    pid /= 10;
  } while (pid != 0);
  while (n > 0)
    line[len++] = digits[--n];
  line[len++] = '\n';

  if (write(report_fd, line, len) < 0) {
    /* (nothing to do about it) */
  }
}

static void check(const char *function)
{
  if (in_child && reports < 10) {
    reports++;
    report(function);
  }
}

/* (runs in the child process right after fork(), see pthread_atfork()) */
static void forkcheck_child(void)
{
  in_child = 1;
  reports = 0;
  report("fork");
}

__attribute__((constructor)) static void forkcheck_init(void)
{
  const char *file = getenv("FORKCHECK_FILE");

  if (file == NULL)
    return;

  report_fd = open(file, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
  unsetenv("FORKCHECK_FILE");
  if (report_fd < 0)
    return;

  pthread_atfork(NULL, NULL, forkcheck_child);
  report("armed");
}

void *malloc(size_t size)
{
  check("malloc");
  return __libc_malloc(size);
}

void *calloc(size_t nmemb, size_t size)
{
  check("calloc");
  return __libc_calloc(nmemb, size);
}

void *realloc(void *ptr, size_t size)
{
  check("realloc");
  return __libc_realloc(ptr, size);
}

void free(void *ptr)
{
  if (ptr != NULL)
    check("free");
  __libc_free(ptr);
}
