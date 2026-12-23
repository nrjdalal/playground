"use client"

import { createContext, useContext } from "react"

const Computer = createContext<"Mac" | "computer">("computer")

export const ComputerProvider = Computer.Provider

// "Mac" or "computer", as the signed-in layout read it from the machine the dashboard runs on.
export const useComputer = () => useContext(Computer)
