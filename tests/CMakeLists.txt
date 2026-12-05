add_executable(ivan-unit felib.cpp)
target_include_directories(ivan-unit SYSTEM PRIVATE vendor)
target_link_libraries(ivan-unit PRIVATE FeLib xbrzscale)
add_test(NAME ivan-unit COMMAND ivan-unit)
