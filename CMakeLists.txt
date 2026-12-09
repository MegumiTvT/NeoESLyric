cmake_minimum_required(VERSION 3.24)
project(NeoESLyric LANGUAGES NONE)
find_package(Python3 REQUIRED COMPONENTS Interpreter)
add_custom_target(foo_neo_eslyric ALL
 COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/scripts/build_native.py"
 WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
 COMMENT "Build Default UI x64 component and package offline resources")
