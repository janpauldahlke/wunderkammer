# Simple: a baseplate with one peg. Two named parts under one group.
import sand3d as s3d


def simple():
    plate = s3d.box("baseplate", 60, 40, 4)
    peg = s3d.at(s3d.cylinder("peg", 8, 12), z=4)
    return s3d.group("simple", plate, peg)