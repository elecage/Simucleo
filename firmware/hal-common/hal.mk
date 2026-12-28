# Shared build rules for the CubeMX-style HAL examples.
# A project Makefile sets TARGET, SRCS (its own .c files) and optionally
# EXTRA_CFLAGS and LDSCRIPT (a linker script of its own), then includes
# this file. KIT := 1 adds the kit drivers (kit.h) of the app-* examples.

FW      := $(dir $(lastword $(MAKEFILE_LIST)))..
VENDOR  := $(FW)/vendor
COMMON  := $(FW)/hal-common
BUILD   ?= build
CC      := arm-none-eabi-gcc
LDSCRIPT ?= $(COMMON)/STM32F401RETx_FLASH.ld

HAL_SRCS := $(addprefix $(VENDOR)/stm32f4xx_hal_driver/Src/stm32f4xx_hal, \
            .c _cortex.c _rcc.c _rcc_ex.c _gpio.c _pwr.c _pwr_ex.c _flash.c _flash_ex.c \
            _uart.c _dma.c _dma_ex.c _exti.c _tim.c _tim_ex.c _adc.c _adc_ex.c _i2c.c _i2c_ex.c _spi.c \
            _rtc.c _rtc_ex.c _iwdg.c _wwdg.c _crc.c _sd.c _pcd.c _pcd_ex.c _hcd.c _i2s.c _i2s_ex.c) \
            $(addprefix $(VENDOR)/stm32f4xx_hal_driver/Src/stm32f4xx_, ll_sdmmc.c ll_usb.c)
COMMON_SRCS := $(COMMON)/Src/stm32f4xx_it.c $(COMMON)/Src/stm32f4xx_hal_msp.c \
               $(COMMON)/Src/clock_config.c $(COMMON)/Src/syscalls.c \
               $(VENDOR)/cmsis_device_f4/Source/system_stm32f4xx.c
KIT_SRCS := $(if $(KIT),$(wildcard $(COMMON)/Src/kit_*.c) $(COMMON)/Src/font5x7.c)
STARTUP := $(VENDOR)/cmsis_device_f4/Source/startup_stm32f401xe.s

CFLAGS  := -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard \
           -DUSE_HAL_DRIVER -DSTM32F401xE -Og $(if $(KIT),-g,-g3) -Wall -fdata-sections -ffunction-sections \
           -I$(COMMON)/Inc -I$(VENDOR)/stm32f4xx_hal_driver/Inc \
           -I$(VENDOR)/cmsis_device_f4/Include -I$(VENDOR)/CMSIS/Include $(EXTRA_CFLAGS)
LDFLAGS := -T$(LDSCRIPT) --specs=nano.specs --specs=nosys.specs \
           -Wl,--gc-sections -Wl,-Map=$(BUILD)/$(TARGET).map -lc -lm

ifdef KIT
# The app-* examples differ only in main.c: the rest is compiled once, into
# hal-common/build. (Written aside and moved, so parallel makes may share it.)
SHARED := $(COMMON)/build
SHARED_OBJS := $(addprefix $(SHARED)/,$(addsuffix .o,$(basename $(notdir $(KIT_SRCS) $(COMMON_SRCS) $(HAL_SRCS) $(STARTUP)))))
vpath %.c $(sort $(dir $(KIT_SRCS) $(COMMON_SRCS) $(HAL_SRCS)))
vpath %.s $(dir $(STARTUP))
COMPILE = $(CC) $(CFLAGS) -c $< -o $@.$$$$ && mv $@.$$$$ $@

$(BUILD)/$(TARGET).elf: $(SRCS) $(SHARED_OBJS) $(LDSCRIPT) $(COMMON)/Inc/kit.h | $(BUILD)
	$(CC) $(CFLAGS) $(SRCS) $(SHARED_OBJS) $(LDFLAGS) -o $@
$(SHARED)/%.o: %.c $(COMMON)/Inc/kit.h | $(SHARED)
	$(COMPILE)
$(SHARED)/%.o: %.s | $(SHARED)
	$(COMPILE)
$(SHARED):
	mkdir -p $@
else
$(BUILD)/$(TARGET).elf: $(SRCS) $(KIT_SRCS) $(COMMON_SRCS) $(HAL_SRCS) $(STARTUP) $(LDSCRIPT) | $(BUILD)
	$(CC) $(CFLAGS) $(SRCS) $(KIT_SRCS) $(COMMON_SRCS) $(HAL_SRCS) $(STARTUP) $(LDFLAGS) -o $@

endif

$(BUILD):
	mkdir -p $@

clean:
	rm -rf $(BUILD)

.PHONY: clean
