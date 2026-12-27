/* Retarget printf() to USART2 (the ST-LINK virtual COM port).
 * Weak, as in CubeMX's syscalls.c: a program may define its own _write(), or
 * the __io_putchar() / __io_getchar() that _write() and _read() call there. */
#include "main.h"

extern int __io_putchar(int ch) __attribute__((weak));
extern int __io_getchar(void) __attribute__((weak));

int __attribute__((weak)) _write(int file, char *ptr, int len)
{
  (void)file;
  if (__io_putchar)
  {
    for (int n = 0; n < len; n++) __io_putchar(*ptr++);
    return len;
  }
  HAL_UART_Transmit(&huart2, (uint8_t *)ptr, (uint16_t)len, HAL_MAX_DELAY);
  return len;
}

/* Minimal newlib stubs, as in CubeMX's syscalls.c. */
#include <errno.h>
#include <sys/stat.h>

int _close(int file) { (void)file; return -1; }
int _fstat(int file, struct stat *st) { (void)file; st->st_mode = S_IFCHR; return 0; }
int _isatty(int file) { (void)file; return 1; }
int _lseek(int file, int ptr, int dir) { (void)file; (void)ptr; (void)dir; return 0; }
int __attribute__((weak)) _read(int file, char *ptr, int len)
{
  (void)file;
  if (!__io_getchar) return 0;
  for (int n = 0; n < len; n++) *ptr++ = (char)__io_getchar();
  return len;
}
