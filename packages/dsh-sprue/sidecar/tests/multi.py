# Multi-part: three named def <part>(): functions, assembled into one group.
# The runner auto-calls the first FunctionDef (main), which calls the parts.
import sand3d as s3d


def main():
    plate = part_plate()
    boss = part_boss()
    pin = part_pin()
    return s3d.group("multi", plate, boss, pin)


def part_plate():
    return s3d.box("plate", 40, 40, 4)


def part_boss():
    boss = s3d.cylinder("boss", 12, 8)
    s3d.at(boss, x=12, y=8, z=4)
    return boss


def part_pin():
    pin = s3d.cylinder("pin", 5, 14)
    s3d.at(pin, x=-12, y=-8, z=4)
    return pin