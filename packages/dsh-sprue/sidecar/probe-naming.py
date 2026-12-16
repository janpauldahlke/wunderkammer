# Naming probe: def name deliberately differs from the object name argument.
# If the GLB node is named "ZebraBox", def names do NOT survive as node names.
import sand3d as s3d


def zebra():
    return s3d.box("ZebraBox", 10, 10, 10)