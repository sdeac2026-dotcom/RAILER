cmake_minimum_required(VERSION 3.16)
project(railer-engine CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(order_book INTERFACE)
target_include_directories(order_book INTERFACE include)

add_executable(engine src/main.cpp)
target_link_libraries(engine PRIVATE order_book)
