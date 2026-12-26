"""Linux CI only. Refuse IPv4/IPv6 socket creation for a child and its descendants."""
import ctypes as c
import os
import socket
import sys


class ArgCompare(c.Structure):
    _fields_ = [("arg", c.c_uint), ("op", c.c_uint),
                ("datum_a", c.c_uint64), ("datum_b", c.c_uint64)]


def check(status):
    if status != 0:
        raise RuntimeError(f"seccomp failed ({status})")


lib = c.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
if not ctx:
    raise RuntimeError("Cannot initialize seccomp")
families = (socket.AF_INET, socket.AF_INET6)
try:
    syscall = lib.seccomp_syscall_resolve_name(b"socket")
    for family in families:
        match = ArgCompare(0, 4, family, 0)  # SCMP_CMP_EQ
        check(lib.seccomp_rule_add_array(ctx, 0x50001, syscall, 1, c.byref(match)))  # EPERM
    check(lib.seccomp_load(ctx))
finally:
    lib.seccomp_release(ctx)

for family in families:
    try:
        with socket.socket(family):
            raise RuntimeError("IP sockets still enabled")
    except PermissionError:
        pass
print("IPv4 and IPv6 socket creation blocked", flush=True)
os.execvp(sys.argv[1], sys.argv[1:])
