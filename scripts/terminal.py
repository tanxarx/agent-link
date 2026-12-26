# A plain pseudo-terminal for the live checks: runs a command in one, copies its screen output to a file, passes stdin to it
# as typing, and answers the few queries a TUI sends to its terminal. No tmux, Superset or real window.
# usage: terminal.py <screen file> <command> [args...]     SIGTERM hangs up, as closing the window does.
import fcntl, os, pty, select, signal, struct, sys, termios

out = open(sys.argv[1], 'ab', 0)
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 160, 0, 0))
signal.signal(signal.SIGTERM, lambda *_: os.close(fd) if sources.pop(0) else None)
ANSWERS = {b'\x1b[6n': b'\x1b[1;1R', b'\x1b[c': b'\x1b[?62c', b'\x1b[?u': b'\x1b[?0u',
           b'\x1b]10;?': b'\x1b]10;rgb:ffff/ffff/ffff\x1b\\', b'\x1b]11;?': b'\x1b]11;rgb:0000/0000/0000\x1b\\'}
sources = [fd, 0]
while sources and sources[0] == fd:
    try:
        ready = select.select(sources, [], [])[0]
        if fd in ready:
            data = os.read(fd, 65536)
            if not data:
                break
            out.write(data)
            for query, answer in ANSWERS.items():
                for _ in range(data.count(query)):
                    os.write(fd, answer)
        if 0 in ready:
            typed = os.read(0, 65536)
            if typed:
                os.write(fd, typed)
            else:
                sources.remove(0)
    except (OSError, ValueError):
        break
status = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
sys.exit(status if status >= 0 else 128 - status)
