/*
 * CubeMX-style HAL example: the MCU as a USB host that reads a keyboard.
 *
 *   USB_OTG_FS (host)      PA11 D-, PA12 D+
 *     A USB-A socket goes to CN10; its VBUS to 5V, for the keyboard lives on
 *     the host's supply. Only full-speed keyboards: many are low speed.
 *
 * The host asks, the device answers. On endpoint 0 the keyboard gets an
 * address, tells what it is, and is switched to the boot protocol. From then
 * on its interrupt endpoint is asked every few milliseconds: it answers NAK
 * when nothing has changed, or a report of 8 bytes with the keys that are
 * held down. Characters are printed on USART2; Caps Lock lights its LED,
 * and LD2 lights while a key is down.
 */
#include <stdio.h>
#include <string.h>
#include "main.h"

UART_HandleTypeDef huart2;
HCD_HandleTypeDef hhcd_USB_OTG_FS;

/* Host channels. */
#define CH_OUT 0
#define CH_IN 1
#define CH_KEYS 2

static volatile uint8_t connected, enabled;
static uint8_t address, mps0;
static uint8_t keys_ep, keys_interval;

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_USB_OTG_FS_HCD_Init(void);

void HAL_HCD_Connect_Callback(HCD_HandleTypeDef *hhcd) { connected = 1; }
void HAL_HCD_Disconnect_Callback(HCD_HandleTypeDef *hhcd) { connected = enabled = 0; }
void HAL_HCD_PortEnabled_Callback(HCD_HandleTypeDef *hhcd) { enabled = 1; }

void OTG_FS_IRQHandler(void) { HAL_HCD_IRQHandler(&hhcd_USB_OTG_FS); }

/* ------------------------------------------------- control transfers */

/* One stage: hand it to a channel, and wait for its end. */
static int stage(uint8_t ch, uint8_t token, uint8_t *data, uint16_t size)
{
  uint32_t from = HAL_GetTick();
  HCD_URBStateTypeDef state;
  HAL_HCD_HC_SubmitRequest(&hhcd_USB_OTG_FS, ch, ch == CH_IN, EP_TYPE_CTRL, token, data, size, 0);
  do
  {
    state = HAL_HCD_HC_GetURBState(&hhcd_USB_OTG_FS, ch);
    if (state == URB_NOTREADY && ch == CH_OUT)
    {
      /* NAK: once more. */
      HAL_HCD_HC_SubmitRequest(&hhcd_USB_OTG_FS, ch, 0, EP_TYPE_CTRL, token, data, size, 0);
    }
  } while ((state == URB_IDLE || state == URB_NOTREADY) && connected && HAL_GetTick() - from < 200);
  return state == URB_DONE;
}

static int control(uint8_t type, uint8_t request, uint16_t value, uint16_t index, void *data, uint16_t length)
{
  uint8_t setup[8] __ALIGNED(4) = {type, request, value, value >> 8, index, index >> 8, length, length >> 8};
  int in = type & 0x80;

  HAL_HCD_HC_Init(&hhcd_USB_OTG_FS, CH_OUT, 0x00, address, HCD_DEVICE_SPEED_FULL, EP_TYPE_CTRL, mps0);
  HAL_HCD_HC_Init(&hhcd_USB_OTG_FS, CH_IN, 0x80, address, HCD_DEVICE_SPEED_FULL, EP_TYPE_CTRL, mps0);
  if (!stage(CH_OUT, 0, setup, 8))
  {
    return 0;
  }
  hhcd_USB_OTG_FS.hc[CH_OUT].toggle_out = 1; /* data starts with DATA1 */
  if (length > 0 && !stage(in ? CH_IN : CH_OUT, 1, data, length))
  {
    return 0;
  }
  /* The status goes the other way. */
  return stage(in ? CH_OUT : CH_IN, 1, NULL, 0);
}

static void print_text(const char *what, uint8_t index)
{
  static uint8_t text[64] __ALIGNED(4);
  /* First its length, then all of it. */
  if (index == 0 || !control(0x80, 6, 0x300 | index, 0x0409, text, 2) || text[0] > sizeof text ||
      !control(0x80, 6, 0x300 | index, 0x0409, text, text[0]))
  {
    return;
  }
  printf("%s: ", what);
  for (int i = 2; i + 1 < text[0]; i += 2)
  {
    printf("%c", text[i + 1] == 0 ? text[i] : '?');
  }
  printf("\r\n");
}

/* Find out what was plugged in, and set it up. */
static int enumerate(void)
{
  static uint8_t buf[256] __ALIGNED(4);
  uint8_t interface = 0, found = 0;

  address = 0;
  mps0 = 8;
  if (!control(0x80, 6, 0x100, 0, buf, 8)) /* the first 8 bytes: how long are its packets? */
  {
    return 0;
  }
  mps0 = buf[7];
  if (!control(0x00, 5, 1, 0, NULL, 0)) /* SET_ADDRESS */
  {
    return 0;
  }
  address = 1;
  HAL_Delay(2);
  if (!control(0x80, 6, 0x100, 0, buf, 18))
  {
    return 0;
  }
  printf("device %02X%02X:%02X%02X\r\n", buf[9], buf[8], buf[11], buf[10]);
  uint8_t maker = buf[14], product = buf[15];
  print_text("  maker", maker);
  print_text("  product", product);

  if (!control(0x80, 6, 0x200, 0, buf, 9))
  {
    return 0;
  }
  uint16_t total = buf[2] | buf[3] << 8;
  if (total > sizeof buf || !control(0x80, 6, 0x200, 0, buf, total))
  {
    return 0;
  }
  for (int i = 0; i < total && buf[i] > 0; i += buf[i])
  {
    const uint8_t *d = &buf[i];
    if (d[1] == 4) /* interface: HID, boot protocol, keyboard? */
    {
      found = d[5] == 3 && d[6] == 1 && d[7] == 1;
      interface = d[2];
    }
    else if (d[1] == 5 && found && (d[2] & 0x80))
    {
      keys_ep = d[2];
      keys_interval = d[6];
      break;
    }
  }
  if (!found)
  {
    printf("  not a keyboard\r\n");
    return 0;
  }
  if (!control(0x00, 9, buf[5], 0, NULL, 0) ||      /* SET_CONFIGURATION */
      !control(0x21, 0x0B, 0, interface, NULL, 0)) /* SET_PROTOCOL: boot */
  {
    return 0;
  }
  control(0x21, 0x0A, 0, interface, NULL, 0); /* SET_IDLE: only changes */
  HAL_HCD_HC_Init(&hhcd_USB_OTG_FS, CH_KEYS, keys_ep, address, HCD_DEVICE_SPEED_FULL, EP_TYPE_INTR, 8);
  hhcd_USB_OTG_FS.hc[CH_KEYS].toggle_in = 0;
  printf("keyboard ready, asked every %u ms\r\n", keys_interval);
  return 1;
}

/* ---------------------------------------------------------- keyboard */

static char character(uint8_t key, int shift)
{
  static const char plain[] = "1234567890\n\x1b\b\t -=[]\\#;'`,./";
  static const char shifted[] = "!@#$%^&*()\n\x1b\b\t _+{}|~:\"~<>?";
  if (key >= 0x04 && key <= 0x1D)
  {
    return (shift ? 'A' : 'a') + key - 0x04;
  }
  if (key >= 0x1E && key < 0x1E + sizeof plain - 1)
  {
    return (shift ? shifted : plain)[key - 0x1E];
  }
  return 0;
}

static void report(const uint8_t *now)
{
  static uint8_t last[8];
  static uint8_t caps;
  int shift = (now[0] & 0x22) != 0; /* left or right */

  for (int i = 2; i < 8; i++)
  {
    /* Only keys that were not down before. */
    if (now[i] == 0 || memchr(&last[2], now[i], 6) != NULL)
    {
      continue;
    }
    if (now[i] == 0x39)
    {
      static uint8_t leds __ALIGNED(4);
      caps = !caps;
      leds = caps << 1;
      control(0x21, 0x09, 0x200, 0, &leds, 1); /* SET_REPORT */
      continue;
    }
    int letter = now[i] >= 0x04 && now[i] <= 0x1D;
    char c = character(now[i], letter ? shift ^ caps : shift);
    if (c == '\n')
    {
      printf("\r\n");
    }
    else if (c != 0)
    {
      printf("%c", c);
    }
  }
  memcpy(last, now, 8);
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, now[2] != 0 ? GPIO_PIN_SET : GPIO_PIN_RESET);
}

static void read_keys(void)
{
  static uint8_t buf[8] __ALIGNED(4);
  uint32_t from = HAL_GetTick();
  HCD_URBStateTypeDef state;
  HAL_HCD_HC_SubmitRequest(&hhcd_USB_OTG_FS, CH_KEYS, 1, EP_TYPE_INTR, 1, buf, 8, 0);
  while (HAL_GetTick() - from < keys_interval)
  {
    state = HAL_HCD_HC_GetURBState(&hhcd_USB_OTG_FS, CH_KEYS);
    if (state == URB_DONE)
    {
      report(buf);
      return;
    }
  }
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  printf("USB host: plug in a keyboard\r\n");
  MX_USB_OTG_FS_HCD_Init();
  HAL_HCD_Start(&hhcd_USB_OTG_FS);

  while (1)
  {
    if (!connected)
    {
      continue;
    }
    HAL_Delay(200); /* its contacts settle, it wakes up */
    enabled = 0;
    HAL_HCD_ResetPort(&hhcd_USB_OTG_FS);
    HAL_Delay(20);
    if (!enabled || !enumerate())
    {
      printf("no answer: unplug it and try again\r\n");
      while (connected)
      {
      }
    }
    while (connected)
    {
      read_keys();
    }
    printf("\r\nunplugged\r\n");
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_USB_OTG_FS_HCD_Init(void)
{
  hhcd_USB_OTG_FS.Instance = USB_OTG_FS;
  hhcd_USB_OTG_FS.Init.Host_channels = 8;
  hhcd_USB_OTG_FS.Init.speed = HCD_SPEED_FULL;
  hhcd_USB_OTG_FS.Init.dma_enable = DISABLE;
  hhcd_USB_OTG_FS.Init.phy_itface = HCD_PHY_EMBEDDED;
  hhcd_USB_OTG_FS.Init.Sof_enable = DISABLE;
  if (HAL_HCD_Init(&hhcd_USB_OTG_FS) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_HCD_MspInit(HCD_HandleTypeDef *hhcd)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  if (hhcd->Instance == USB_OTG_FS)
  {
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitStruct.Pin = GPIO_PIN_11 | GPIO_PIN_12;
    GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    GPIO_InitStruct.Alternate = GPIO_AF10_OTG_FS;
    HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
    __HAL_RCC_USB_OTG_FS_CLK_ENABLE();
    HAL_NVIC_SetPriority(OTG_FS_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(OTG_FS_IRQn);
  }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LD2_GPIO_Port, &GPIO_InitStruct);
}

static void MX_USART2_UART_Init(void)
{
  huart2.Instance = USART2;
  huart2.Init.BaudRate = 115200;
  huart2.Init.WordLength = UART_WORDLENGTH_8B;
  huart2.Init.StopBits = UART_STOPBITS_1;
  huart2.Init.Parity = UART_PARITY_NONE;
  huart2.Init.Mode = UART_MODE_TX_RX;
  huart2.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart2.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart2) != HAL_OK)
  {
    Error_Handler();
  }
}
