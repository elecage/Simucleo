/*
 * CubeMX-style HAL example: a USB device, a serial port of its own (CDC-ACM).
 *
 *   USB_OTG_FS (device)    PA11 D-, PA12 D+
 *     Its 48 MHz are the PLL's Q output. The board has no USB connector for
 *     the MCU: a cable or a breakout goes to CN10. The board is powered
 *     through the ST-LINK, so VBUS is not looked at.
 *
 *   B1 (PC13)  sends a line to the PC
 *   LD2 (PA5)  switched by "led on" and "led off" from the PC
 *
 * A device is what it answers: the PC asks for descriptors on endpoint 0
 * (enumeration), finds the class CDC-ACM there, and opens a serial port.
 * Text then goes over the bulk endpoints 1 IN and 1 OUT. CubeMX puts ST's
 * USB device library here; this example has the few requests that are
 * needed in its own code, on top of HAL_PCD. USART2 prints what happens.
 */
#include <stdio.h>
#include <string.h>
#include "main.h"

UART_HandleTypeDef huart2;
PCD_HandleTypeDef hpcd_USB_OTG_FS;

#define EP_DATA_OUT 0x01
#define EP_DATA_IN 0x81
#define EP_NOTIFY 0x82
#define PACKET 64

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_USB_OTG_FS_PCD_Init(void);

/* ------------------------------------------------------- descriptors */

#define LOW(x) ((x) & 0xFF)
#define HIGH(x) ((x) >> 8)

static const uint8_t device_desc[18] = {
    18, 1,                  /* device descriptor */
    0x00, 0x02,             /* USB 2.0 */
    2, 0, 0,                /* class CDC */
    PACKET,                 /* endpoint 0 */
    0x09, 0x12, 0x01, 0x00, /* VID 0x1209, PID 0x0001: for tests only */
    0x00, 0x01,             /* version 1.00 */
    1, 2, 3,                /* texts: manufacturer, product, serial number */
    1,                      /* one configuration */
};

#define CONFIG_SIZE 67
static const uint8_t config_desc[CONFIG_SIZE] = {
    9, 2, LOW(CONFIG_SIZE), HIGH(CONFIG_SIZE), 2, 1, 0, 0xC0, 50, /* two interfaces, self-powered */
    /* Interface 0: control */
    9, 4, 0, 0, 1, 2, 2, 1, 0,
    5, 0x24, 0x00, 0x10, 0x01, /* CDC 1.10 */
    5, 0x24, 0x01, 0, 1,       /* call management */
    4, 0x24, 0x02, 2,          /* takes SET_LINE_CODING */
    5, 0x24, 0x06, 0, 1,       /* interfaces 0 and 1 belong together */
    7, 5, EP_NOTIFY, 3, 8, 0, 16,
    /* Interface 1: data */
    9, 4, 1, 0, 2, 0x0A, 0, 0, 0,
    7, 5, EP_DATA_OUT, 2, PACKET, 0, 0,
    7, 5, EP_DATA_IN, 2, PACKET, 0, 0,
};

static const char *const texts[] = {"", "Simucleo", "Nucleo-F401RE USB serial", "0001"};

/* -------------------------------------------------------- endpoint 0 */

static const uint8_t *ep0_data; /* still to be sent */
static uint16_t ep0_left;
static uint8_t ep0_zero; /* an empty packet ends it */
static uint8_t ep0_buf[PACKET];
static uint8_t request; /* whose data endpoint 0 receives */

static uint8_t line_coding[7] = {0x00, 0xC2, 0x01, 0x00, 0, 0, 8}; /* 115200 8N1 */
static volatile uint8_t configured, port_open, sending;

/* Text from the PC. */
static uint8_t rx_packet[PACKET];
static volatile uint32_t rx_length;

static void ep0_next(void)
{
  uint16_t n = ep0_left < PACKET ? ep0_left : PACKET;
  HAL_PCD_EP_Transmit(&hpcd_USB_OTG_FS, 0x80, (uint8_t *)ep0_data, n);
  ep0_data += n;
  ep0_left -= n;
}

/* Answer a request with data, no more than the PC asked for. */
static void ep0_send(const void *data, uint16_t size, uint16_t asked)
{
  ep0_data = data;
  ep0_left = size < asked ? size : asked;
  ep0_zero = size < asked && size % PACKET == 0;
  ep0_next();
}

static void ep0_done(void) { HAL_PCD_EP_Transmit(&hpcd_USB_OTG_FS, 0x80, NULL, 0); }

static void ep0_stall(void)
{
  HAL_PCD_EP_SetStall(&hpcd_USB_OTG_FS, 0x80);
  HAL_PCD_EP_SetStall(&hpcd_USB_OTG_FS, 0x00);
}

static void send_descriptor(uint8_t type, uint8_t index, uint16_t asked)
{
  if (type == 1)
  {
    ep0_send(device_desc, sizeof device_desc, asked);
  }
  else if (type == 2)
  {
    ep0_send(config_desc, sizeof config_desc, asked);
  }
  else if (type == 3 && index == 0)
  {
    static const uint8_t english[] = {4, 3, 0x09, 0x04};
    ep0_send(english, sizeof english, asked);
  }
  else if (type == 3 && index < sizeof texts / sizeof texts[0])
  {
    /* UTF-16 */
    uint8_t n = strlen(texts[index]);
    ep0_buf[0] = 2 + 2 * n;
    ep0_buf[1] = 3;
    for (int i = 0; i < n; i++)
    {
      ep0_buf[2 + 2 * i] = texts[index][i];
      ep0_buf[3 + 2 * i] = 0;
    }
    ep0_send(ep0_buf, ep0_buf[0], asked);
  }
  else
  {
    ep0_stall();
  }
}

void HAL_PCD_SetupStageCallback(PCD_HandleTypeDef *hpcd)
{
  const uint8_t *s = (const uint8_t *)hpcd->Setup;
  uint16_t value = s[2] | s[3] << 8, length = s[6] | s[7] << 8;
  static const uint8_t zeros[2];

  switch (s[0] << 8 | s[1])
  {
  case 0x8006: /* GET_DESCRIPTOR */
    send_descriptor(HIGH(value), LOW(value), length);
    break;
  case 0x0005: /* SET_ADDRESS */
    HAL_PCD_SetAddress(hpcd, value);
    ep0_done();
    break;
  case 0x0009: /* SET_CONFIGURATION */
    configured = value;
    if (configured)
    {
      HAL_PCD_EP_Open(hpcd, EP_DATA_IN, PACKET, EP_TYPE_BULK);
      HAL_PCD_EP_Open(hpcd, EP_DATA_OUT, PACKET, EP_TYPE_BULK);
      HAL_PCD_EP_Open(hpcd, EP_NOTIFY, 8, EP_TYPE_INTR);
      HAL_PCD_EP_Receive(hpcd, EP_DATA_OUT, rx_packet, PACKET);
    }
    ep0_done();
    break;
  case 0x8008: /* GET_CONFIGURATION */
    ep0_buf[0] = configured;
    ep0_send(ep0_buf, 1, length);
    break;
  case 0x8000: /* GET_STATUS */
  case 0x8100:
  case 0x8200:
    ep0_send(zeros, 2, length);
    break;
  case 0x0201: /* CLEAR_FEATURE: halt */
    HAL_PCD_EP_ClrStall(hpcd, s[4]);
    ep0_done();
    break;
  case 0x2120: /* SET_LINE_CODING: 7 bytes follow */
    request = s[1];
    HAL_PCD_EP_Receive(hpcd, 0x00, ep0_buf, length < PACKET ? length : PACKET);
    break;
  case 0xA121: /* GET_LINE_CODING */
    ep0_send(line_coding, sizeof line_coding, length);
    break;
  case 0x2122: /* SET_CONTROL_LINE_STATE: bit 0 is DTR */
    port_open = value & 1;
    ep0_done();
    break;
  default:
    ep0_stall();
  }
}

void HAL_PCD_DataInStageCallback(PCD_HandleTypeDef *hpcd, uint8_t epnum)
{
  if (epnum == (EP_DATA_IN & 0xF))
  {
    sending = 0;
  }
  else if (epnum == 0 && ep0_data != NULL)
  {
    if (ep0_left > 0 || ep0_zero)
    {
      ep0_zero = ep0_left > 0 && ep0_zero;
      ep0_next();
    }
    else
    {
      ep0_data = NULL;
      HAL_PCD_EP_Receive(hpcd, 0x00, NULL, 0); /* the PC's empty packet */
    }
  }
}

void HAL_PCD_DataOutStageCallback(PCD_HandleTypeDef *hpcd, uint8_t epnum)
{
  if (epnum == EP_DATA_OUT)
  {
    /* The next packet is taken once main() has dealt with this one. */
    rx_length = HAL_PCD_EP_GetRxCount(hpcd, epnum);
    if (rx_length == 0)
    {
      HAL_PCD_EP_Receive(hpcd, EP_DATA_OUT, rx_packet, PACKET);
    }
  }
  else if (epnum == 0 && request == 0x20)
  {
    request = 0;
    memcpy(line_coding, ep0_buf, sizeof line_coding);
    ep0_done();
  }
}

void HAL_PCD_ResetCallback(PCD_HandleTypeDef *hpcd)
{
  configured = port_open = sending = 0;
  rx_length = 0;
  ep0_data = NULL;
  HAL_PCD_EP_Open(hpcd, 0x00, PACKET, EP_TYPE_CTRL);
  HAL_PCD_EP_Open(hpcd, 0x80, PACKET, EP_TYPE_CTRL);
}

/* No traffic for 3 ms: the PC sleeps, or the cable is out. */
void HAL_PCD_SuspendCallback(PCD_HandleTypeDef *hpcd) { port_open = 0; }

void OTG_FS_IRQHandler(void) { HAL_PCD_IRQHandler(&hpcd_USB_OTG_FS); }

/* ------------------------------------------------------- application */

static void usb_print(const char *text)
{
  static uint8_t packet[256];
  uint16_t n = strlen(text);
  uint32_t from = HAL_GetTick();
  while (sending && HAL_GetTick() - from < 100)
  {
  }
  if (!configured || sending || n > sizeof packet)
  {
    return;
  }
  memcpy(packet, text, n);
  sending = 1;
  HAL_PCD_EP_Transmit(&hpcd_USB_OTG_FS, EP_DATA_IN, packet, n);
}

static void command(const char *line)
{
  char reply[96];
  if (strcmp(line, "led on") == 0 || strcmp(line, "led off") == 0)
  {
    int on = line[5] == 'n';
    HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, on ? GPIO_PIN_SET : GPIO_PIN_RESET);
    snprintf(reply, sizeof reply, "LD2 is %s\r\n", on ? "on" : "off");
  }
  else if (strcmp(line, "time") == 0)
  {
    snprintf(reply, sizeof reply, "%lu ms since reset\r\n", (unsigned long)HAL_GetTick());
  }
  else
  {
    snprintf(reply, sizeof reply, "you typed \"%s\" (try led on, led off, time)\r\n", line);
  }
  printf("PC: %s\r\n", line);
  usb_print(reply);
}

int main(void)
{
  char line[41];
  unsigned length = 0, presses = 0;
  int was_open = 0;
  GPIO_PinState button = GPIO_PIN_SET;

  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  printf("USB device: serial port (CDC-ACM)\r\n");
  MX_USB_OTG_FS_PCD_Init();
  HAL_PCD_Start(&hpcd_USB_OTG_FS); /* pulls D+ up: the PC sees a device */

  while (1)
  {
    if (port_open != was_open)
    {
      was_open = port_open;
      printf("port %s\r\n", was_open ? "open" : "closed");
      if (was_open)
      {
        usb_print("Hello from the Nucleo!\r\n");
      }
    }
    if (rx_length > 0)
    {
      for (uint32_t i = 0; i < rx_length; i++)
      {
        char c = rx_packet[i];
        if (c == '\r' || c == '\n')
        {
          line[length] = 0;
          if (length > 0)
          {
            command(line);
          }
          length = 0;
        }
        else if (length < sizeof line - 1)
        {
          line[length++] = c;
        }
      }
      rx_length = 0;
      HAL_PCD_EP_Receive(&hpcd_USB_OTG_FS, EP_DATA_OUT, rx_packet, PACKET);
    }
    GPIO_PinState now = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin);
    if (now != button)
    {
      button = now;
      if (now == GPIO_PIN_RESET)
      {
        char text[32];
        snprintf(text, sizeof text, "button: %u\r\n", ++presses);
        usb_print(text);
      }
      HAL_Delay(20); /* bounce */
    }
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_USB_OTG_FS_PCD_Init(void)
{
  hpcd_USB_OTG_FS.Instance = USB_OTG_FS;
  hpcd_USB_OTG_FS.Init.dev_endpoints = 4;
  hpcd_USB_OTG_FS.Init.speed = PCD_SPEED_FULL;
  hpcd_USB_OTG_FS.Init.dma_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.phy_itface = PCD_PHY_EMBEDDED;
  hpcd_USB_OTG_FS.Init.Sof_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.low_power_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.lpm_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.vbus_sensing_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.use_dedicated_ep1 = DISABLE;
  if (HAL_PCD_Init(&hpcd_USB_OTG_FS) != HAL_OK)
  {
    Error_Handler();
  }
  /* 320 words of FIFO: all receivers, then each transmitter. */
  HAL_PCDEx_SetRxFiFo(&hpcd_USB_OTG_FS, 0x80);
  HAL_PCDEx_SetTxFiFo(&hpcd_USB_OTG_FS, 0, 0x20);
  HAL_PCDEx_SetTxFiFo(&hpcd_USB_OTG_FS, 1, 0x80);
  HAL_PCDEx_SetTxFiFo(&hpcd_USB_OTG_FS, 2, 0x10);
}

void HAL_PCD_MspInit(PCD_HandleTypeDef *hpcd)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  if (hpcd->Instance == USB_OTG_FS)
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
