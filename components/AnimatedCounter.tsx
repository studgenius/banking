'use client'
import CountUp from "react-countup"

const AnimatedCounter = ({ amount }: { amount: number }) => {
    return (
        <div className="w-full">
            <CountUp
                decimal=","
                suffix=" FCFA"
                separator=" "
                decimals={0}
                end={amount} />
        </div>
    )
}

export default AnimatedCounter