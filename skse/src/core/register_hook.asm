; Stands in for SKSE's RegisterListener (handle, sender, callback). It asks C++ what to register in the
; callback's place, then JUMPS to the function that was there, with this mod's own return address
; still on the stack: another mod wrapping the same function (a load time profiler) sees the same
; caller it would have seen without us.

EXTERN ModRewindWrapListener:PROC
EXTERN ModRewindNextRegister:QWORD

.code

ModRewindRegisterHook PROC FRAME
    sub     rsp, 48h
    .allocstack 48h
    .endprolog
    mov     [rsp+30h], rcx          ; handle
    mov     [rsp+38h], rdx          ; sender
    mov     rcx, rdx                ; (sender,
    mov     rdx, r8                 ;  callback,
    mov     r8, [rsp+48h]           ;  who called)
    call    ModRewindWrapListener
    mov     r8, rax                 ; the callback to register
    mov     rcx, [rsp+30h]
    mov     rdx, [rsp+38h]
    add     rsp, 48h
    jmp     QWORD PTR [ModRewindNextRegister]
ModRewindRegisterHook ENDP

END
