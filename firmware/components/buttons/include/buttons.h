// USER button (active-low): short press and long press (3 s, fires while held).
#pragma once

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { BUTTON_SHORT, BUTTON_LONG } button_event_t;

typedef void (*button_cb_t)(button_event_t ev);

// Starts a 10 ms polling task. The callback runs in that task; keep it short (post to a queue).
void buttons_start(button_cb_t cb);

#ifdef __cplusplus
}
#endif
